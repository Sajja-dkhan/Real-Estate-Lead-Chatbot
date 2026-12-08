/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Home,
  Info,
  Lock,
  Moon,
  Plus,
  RefreshCw,
  Send,
  Settings,
  Sun,
  Wifi,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

// ============================================================================
// CONFIGURATION CONSTANTS
// ============================================================================

const APP_TITLE = 'HomeSell Assistant';
const APP_SUBTITLE = 'Get your home sold faster';
const DEFAULT_TIMEOUT = 60000; // 60 seconds webhook request timeout
const WEBHOOK_SOURCE = 'real-estate-chatbot-ui';

const WELCOME_MESSAGE =
  "Hi! 👋 I'm your property assistant. Tell me a little about the home you'd like to sell and I'll help you get started.";

const QUICK_REPLIES = [
  'I want to sell my house',
  'Get a free valuation',
  'How does it work?',
] as const;

const STORAGE_KEYS = {
  WEBHOOK_SETTINGS: 'homesell_webhook_settings_v1',
  SESSION_ID: 'homesell_session_id_v1',
  CHAT_HISTORY: 'homesell_chat_history_v1',
  THEME: 'homesell_theme_v1',
} as const;

// ============================================================================
// TYPES
// ============================================================================

type WebhookMode = 'test' | 'production';
type ThemeMode = 'light' | 'dark';

interface WebhookSettings {
  testUrl: string;
  productionUrl: string;
  mode: WebhookMode;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  content: string;
  timestamp: string;
  failedPayloadText?: string;
}

interface ToastItem {
  id: string;
  type: 'success' | 'error' | 'info';
  title: string;
  description?: string;
}

// ============================================================================
// UTILITIES
// ============================================================================

/**
 * Generates a unique session or message ID.
 */
function createUniqueId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Validates that a webhook URL starts with http:// or https:// and is well-formed.
 */
function isValidHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Formats an ISO timestamp for compact, scannable display.
 */
function formatTime(isoString: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(isoString));
  } catch {
    return '';
  }
}

/**
 * Parses flexible n8n webhook response shapes:
 * - { output: "..." }
 * - { reply: "..." }
 * - { message: "..." }
 * - { text: "..." }
 * - Array where the first item contains one of those keys
 * - Plain text response
 */
function extractReplyFromPayload(rawBody: string, contentType: string | null): string {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    throw new Error('The webhook returned an empty response.');
  }

  const looksLikeJson =
    (contentType && contentType.toLowerCase().includes('application/json')) ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[');

  if (!looksLikeJson) {
    return trimmed;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // If content-type claimed JSON or looked like JSON but wasn't valid JSON,
    // fall back to returning the plain text safely.
    return trimmed;
  }

  const pickTextKey = (obj: Record<string, unknown>): string | null => {
    const candidateKeys = ['output', 'reply', 'message', 'text'] as const;
    for (const key of candidateKeys) {
      const value = obj[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
      if (typeof value === 'number' || typeof value === 'boolean') {
        return String(value);
      }
    }
    return null;
  };

  if (typeof parsed === 'string') {
    if (!parsed.trim()) {
      throw new Error('The webhook returned an empty response.');
    }
    return parsed.trim();
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      throw new Error('The webhook returned an empty array.');
    }
    const first = parsed[0];
    if (typeof first === 'string' && first.trim()) {
      return first.trim();
    }
    if (first && typeof first === 'object') {
      const extracted = pickTextKey(first as Record<string, unknown>);
      if (extracted) return extracted;
    }
    throw new Error(
      'Response array did not contain "output", "reply", "message", or "text".'
    );
  }

  if (parsed && typeof parsed === 'object') {
    const extracted = pickTextKey(parsed as Record<string, unknown>);
    if (extracted) return extracted;
    throw new Error(
      'Response JSON did not contain "output", "reply", "message", or "text".'
    );
  }

  throw new Error('Unexpected webhook response format.');
}

/**
 * Creates the initial welcome message array.
 */
function createInitialMessages(): ChatMessage[] {
  return [
    {
      id: createUniqueId('msg'),
      role: 'assistant',
      content: WELCOME_MESSAGE,
      timestamp: new Date().toISOString(),
    },
  ];
}

/**
 * Safely renders inline markdown (**bold**, *italic*, `code`) into React nodes.
 */
function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyCounter = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const segment = match[0];
    if (segment.startsWith('**') && segment.endsWith('**')) {
      tokens.push(
        <strong key={`md_${keyCounter++}`} className="font-semibold">
          {segment.slice(2, -2)}
        </strong>
      );
    } else if (segment.startsWith('*') && segment.endsWith('*')) {
      tokens.push(
        <em key={`md_${keyCounter++}`} className="italic">
          {segment.slice(1, -1)}
        </em>
      );
    } else if (segment.startsWith('`') && segment.endsWith('`')) {
      tokens.push(
        <code
          key={`md_${keyCounter++}`}
          className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[0.85em] dark:bg-white/10"
        >
          {segment.slice(1, -1)}
        </code>
      );
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }

  return tokens.length > 0 ? tokens : [text];
}

/**
 * Renders AI reply content with line breaks, bullet lists, numbered lists, and inline markdown.
 */
function FormattedMessageContent({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Unordered list block
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`blk_${blockKey++}`} className="my-1.5 list-disc space-y-1 pl-5">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list block
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`blk_${blockKey++}`} className="my-1.5 list-decimal space-y-1 pl-5">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Blank line spacer
    if (trimmed === '') {
      blocks.push(<div key={`blk_${blockKey++}`} className="h-2" aria-hidden="true" />);
      i++;
      continue;
    }

    // Regular text line
    blocks.push(
      <p key={`blk_${blockKey++}`} className="leading-relaxed">
        {renderInlineMarkdown(line)}
      </p>
    );
    i++;
  }

  return <div className="space-y-0.5 text-[15px] break-words">{blocks}</div>;
}

// ============================================================================
// MAIN APPLICATION COMPONENT
// ============================================================================

export default function App() {
  // --- Theme State ---
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.THEME);
      if (saved === 'dark' || saved === 'light') return saved;
      if (
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches
      ) {
        return 'dark';
      }
    } catch {
      // Ignore storage access failures
    }
    return 'light';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(STORAGE_KEYS.THEME, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  // --- Webhook Settings State ---
  const [settings, setSettings] = useState<WebhookSettings>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.WEBHOOK_SETTINGS);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<WebhookSettings>;
        return {
          testUrl: typeof parsed.testUrl === 'string' ? parsed.testUrl : '',
          productionUrl:
            typeof parsed.productionUrl === 'string' ? parsed.productionUrl : '',
          mode: parsed.mode === 'production' ? 'production' : 'test',
        };
      }
    } catch {
      // Fall back to defaults
    }
    return {
      testUrl: '',
      productionUrl: '',
      mode: 'test',
    };
  });

  // --- Session & Chat History State ---
  const [sessionId, setSessionId] = useState<string>(() => {
    try {
      const existing = localStorage.getItem(STORAGE_KEYS.SESSION_ID);
      if (existing && existing.trim()) return existing;
    } catch {
      // Ignore storage errors
    }
    const fresh = createUniqueId('sess');
    try {
      localStorage.setItem(STORAGE_KEYS.SESSION_ID, fresh);
    } catch {
      // Ignore storage errors
    }
    return fresh;
  });

  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.CHAT_HISTORY);
      if (raw) {
        const parsed = JSON.parse(raw) as ChatMessage[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Fall back to welcome message
    }
    return createInitialMessages();
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.CHAT_HISTORY, JSON.stringify(messages));
    } catch {
      // Ignore storage write errors
    }
  }, [messages]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.SESSION_ID, sessionId);
    } catch {
      // Ignore storage write errors
    }
  }, [sessionId]);

  // --- UI & Interaction State ---
  const [inputValue, setInputValue] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isNewChatConfirmOpen, setIsNewChatConfirmOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // --- Settings Form Draft State ---
  const [draftTestUrl, setDraftTestUrl] = useState(settings.testUrl);
  const [draftProductionUrl, setDraftProductionUrl] = useState(settings.productionUrl);
  const [draftMode, setDraftMode] = useState<WebhookMode>(settings.mode);
  const [urlErrors, setUrlErrors] = useState<{ testUrl?: string; productionUrl?: string }>(
    {}
  );
  const [isTestingConnection, setIsTestingConnection] = useState(false);

  // --- Refs ---
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);

  // --- Toast Helper ---
  const addToast = useCallback(
    (type: ToastItem['type'], title: string, description?: string) => {
      const id = createUniqueId('toast');
      setToasts((prev) => [...prev, { id, type, title, description }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 4500);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // --- Derived Values ---
  const activeWebhookUrl = useMemo(() => {
    return settings.mode === 'production'
      ? settings.productionUrl.trim()
      : settings.testUrl.trim();
  }, [settings]);

  const isWebhookConfigured = useMemo(
    () => isValidHttpUrl(activeWebhookUrl),
    [activeWebhookUrl]
  );

  const userMessageCount = useMemo(
    () => messages.filter((m) => m.role === 'user').length,
    [messages]
  );

  const currentProgressStep = useMemo(() => {
    if (userMessageCount <= 1) return 0; // Contact info
    if (userMessageCount <= 4) return 1; // Property details
    return 2; // Done
  }, [userMessageCount]);

  // --- Auto-scroll to latest message ---
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, isSending]);

  // --- Auto-grow textarea ---
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(el.scrollHeight, 140);
    el.style.height = `${Math.max(nextHeight, 44)}px`;
  }, [inputValue]);

  // --- Sync draft form when opening settings ---
  const openSettingsPanel = useCallback(() => {
    setDraftTestUrl(settings.testUrl);
    setDraftProductionUrl(settings.productionUrl);
    setDraftMode(settings.mode);
    setUrlErrors({});
    setIsSettingsOpen(true);
  }, [settings]);

  // --- Close modals on Escape ---
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isSettingsOpen) setIsSettingsOpen(false);
        if (isNewChatConfirmOpen) setIsNewChatConfirmOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSettingsOpen, isNewChatConfirmOpen]);

  // --- Core Webhook POST Call ---
  const postToWebhook = useCallback(
    async (
      targetUrl: string,
      messageText: string,
      mode: WebhookMode,
      activeSessionId: string
    ): Promise<string> => {
      const controller = new AbortController();
      activeAbortRef.current = controller;
      const timeoutId = window.setTimeout(() => controller.abort(), DEFAULT_TIMEOUT);

      try {
        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: activeSessionId,
            message: messageText,
            timestamp: new Date().toISOString(),
            mode,
            source: WEBHOOK_SOURCE,
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          let serverDetail = '';
          try {
            serverDetail = (await response.text()).trim();
          } catch {
            // Ignore unreadable error body
          }
          const suffix = serverDetail ? `: ${serverDetail.slice(0, 140)}` : '';
          throw new Error(`Webhook responded with HTTP ${response.status}${suffix}`);
        }

        const rawText = await response.text();
        const contentType = response.headers.get('content-type');
        return extractReplyFromPayload(rawText, contentType);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw new Error(
            'The request timed out after 60 seconds. Please check your n8n workflow and try again.'
          );
        }
        if (err instanceof TypeError) {
          throw new Error(
            'Network error: Could not reach the webhook URL. Verify the URL and CORS settings in n8n.'
          );
        }
        throw err instanceof Error
          ? err
          : new Error('An unexpected error occurred while contacting the assistant.');
      } finally {
        window.clearTimeout(timeoutId);
        activeAbortRef.current = null;
      }
    },
    []
  );

  // --- Send Message Handler ---
  const sendMessage = useCallback(
    async (rawText: string, options?: { skipUserBubble?: boolean; replaceErrorId?: string }) => {
      const trimmed = rawText.trim();
      if (!trimmed || isSending) return;

      if (!options?.skipUserBubble) {
        const userMessage: ChatMessage = {
          id: createUniqueId('msg'),
          role: 'user',
          content: trimmed,
          timestamp: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, userMessage]);
        setInputValue('');
      } else if (options.replaceErrorId) {
        setMessages((prev) => prev.filter((m) => m.id !== options.replaceErrorId));
      }

      if (!isValidHttpUrl(activeWebhookUrl)) {
        const modeLabel = settings.mode === 'production' ? 'Production' : 'Test';
        const errorMsg: ChatMessage = {
          id: createUniqueId('err'),
          role: 'error',
          content: `No valid ${modeLabel} webhook URL is configured. Open Webhook Settings to add your n8n URL, then retry.`,
          timestamp: new Date().toISOString(),
          failedPayloadText: trimmed,
        };
        setMessages((prev) => [...prev, errorMsg]);
        addToast('error', 'Webhook URL missing', `Configure a valid ${modeLabel} URL first.`);
        return;
      }

      setIsSending(true);
      try {
        const replyText = await postToWebhook(
          activeWebhookUrl,
          trimmed,
          settings.mode,
          sessionId
        );
        const assistantMessage: ChatMessage = {
          id: createUniqueId('msg'),
          role: 'assistant',
          content: replyText,
          timestamp: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, assistantMessage]);
      } catch (err) {
        const errorText =
          err instanceof Error ? err.message : 'Failed to receive a reply from the webhook.';
        const errorMessage: ChatMessage = {
          id: createUniqueId('err'),
          role: 'error',
          content: errorText,
          timestamp: new Date().toISOString(),
          failedPayloadText: trimmed,
        };
        setMessages((prev) => [...prev, errorMessage]);
      } finally {
        setIsSending(false);
        // Refocus composer for smooth desktop chatting
        window.setTimeout(() => {
          textareaRef.current?.focus();
        }, 40);
      }
    },
    [isSending, activeWebhookUrl, settings.mode, sessionId, postToWebhook, addToast]
  );

  // --- Form Submit & Keyboard Handling ---
  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendMessage(inputValue);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessage(inputValue);
  };

  // --- New Chat Confirmation ---
  const confirmNewChat = () => {
    if (activeAbortRef.current) {
      activeAbortRef.current.abort();
    }
    const newSession = createUniqueId('sess');
    setSessionId(newSession);
    setMessages(createInitialMessages());
    setInputValue('');
    setIsSending(false);
    setIsNewChatConfirmOpen(false);
    addToast('info', 'Started a new chat', 'Conversation cleared and new session created.');
  };

  // --- Settings Validation & Save ---
  const validateDraftUrls = (): boolean => {
    const nextErrors: { testUrl?: string; productionUrl?: string } = {};
    if (draftTestUrl.trim() && !isValidHttpUrl(draftTestUrl)) {
      nextErrors.testUrl = 'Must be a valid URL starting with http:// or https://';
    }
    if (draftProductionUrl.trim() && !isValidHttpUrl(draftProductionUrl)) {
      nextErrors.productionUrl = 'Must be a valid URL starting with http:// or https://';
    }
    setUrlErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleSaveSettings = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateDraftUrls()) {
      addToast('error', 'Invalid URL format', 'Please fix the highlighted URL field.');
      return;
    }

    const nextSettings: WebhookSettings = {
      testUrl: draftTestUrl.trim(),
      productionUrl: draftProductionUrl.trim(),
      mode: draftMode,
    };

    setSettings(nextSettings);
    try {
      localStorage.setItem(STORAGE_KEYS.WEBHOOK_SETTINGS, JSON.stringify(nextSettings));
    } catch {
      // Ignore storage write errors
    }

    setIsSettingsOpen(false);
    addToast(
      'success',
      'Webhook settings saved',
      `Active mode: ${nextSettings.mode === 'production' ? 'Production' : 'Test'}`
    );
  };

  // --- Test Connection Handler ---
  const handleTestConnection = async () => {
    if (!validateDraftUrls()) {
      addToast('error', 'Invalid URL format', 'Enter a valid http:// or https:// URL first.');
      return;
    }

    const candidateUrl =
      draftMode === 'production' ? draftProductionUrl.trim() : draftTestUrl.trim();

    if (!isValidHttpUrl(candidateUrl)) {
      const modeName = draftMode === 'production' ? 'Production' : 'Test';
      setUrlErrors((prev) => ({
        ...prev,
        [draftMode === 'production' ? 'productionUrl' : 'testUrl']: `Enter a ${modeName} Webhook URL to test.`,
      }));
      addToast('error', `Missing ${modeName} URL`, 'Paste your n8n webhook URL before testing.');
      return;
    }

    setIsTestingConnection(true);
    try {
      const reply = await postToWebhook(candidateUrl, 'ping', draftMode, sessionId);
      addToast(
        'success',
        'Connection successful',
        `Received reply: "${reply.slice(0, 80)}${reply.length > 80 ? '...' : ''}"`
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to connect to the webhook.';
      addToast('error', 'Connection test failed', message);
    } finally {
      setIsTestingConnection(false);
    }
  };

  const showQuickReplies = messages.length === 1 && messages[0].role === 'assistant';

  return (
    <div className="flex h-dvh min-h-dvh w-full flex-col bg-gradient-to-b from-[#F8F7F4] via-[#F3F1EC] to-[#EAE6DD] text-slate-900 transition-colors duration-200 dark:from-[#0B1117] dark:via-[#0D141C] dark:to-[#090D12] dark:text-slate-100">
      {/* Main Chat Container */}
      <div className="mx-auto flex h-full w-full max-w-4xl flex-1 flex-col md:px-6 md:py-5">
        <main className="flex flex-1 flex-col overflow-hidden bg-white shadow-sm dark:bg-[#111820] md:rounded-2xl md:border md:border-[#E5E2DC] md:dark:border-slate-800">
          {/* ================================================================
              HEADER
             ================================================================ */}
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E5E2DC] bg-white px-4 py-3.5 dark:border-slate-800 dark:bg-[#111820] sm:px-6">
            {/* Brand & Subtitle */}
            <div className="flex min-w-0 items-center gap-3">
              <div
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0F766E] text-white shadow-xs dark:bg-teal-600"
                aria-hidden="true"
              >
                <Home className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="font-display truncate text-base font-bold tracking-tight text-slate-900 dark:text-slate-50 sm:text-lg">
                    {APP_TITLE}
                  </h1>
                  <span
                    className="inline-flex h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-500 ring-2 ring-emerald-500/20"
                    title="Online"
                    aria-label="Assistant online"
                  />
                </div>
                <p className="truncate text-xs text-slate-500 dark:text-slate-400 sm:text-[13px]">
                  {APP_SUBTITLE}
                </p>
              </div>
            </div>

            {/* Right Controls */}
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {/* Mode Badge (Orange = Test, Green = Production) */}
              <button
                type="button"
                onClick={openSettingsPanel}
                aria-label={`Active webhook mode: ${
                  settings.mode === 'production' ? 'Production' : 'Test'
                }. Click to configure webhook settings.`}
                className={`inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E] dark:focus-visible:ring-teal-400 ${
                  settings.mode === 'production'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-900/60'
                    : 'border-orange-200 bg-orange-50 text-orange-800 hover:bg-orange-100 dark:border-orange-800/70 dark:bg-orange-950/60 dark:text-orange-300 dark:hover:bg-orange-900/60'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    settings.mode === 'production' ? 'bg-emerald-500' : 'bg-orange-500'
                  }`}
                  aria-hidden="true"
                />
                <span>{settings.mode === 'production' ? 'Production' : 'Test'}</span>
              </button>

              {/* Light / Dark Mode Toggle */}
              <button
                type="button"
                onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                aria-label={
                  theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
                }
                title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-transparent text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white dark:focus-visible:ring-teal-400"
              >
                {theme === 'dark' ? (
                  <Sun className="h-[18px] w-[18px]" />
                ) : (
                  <Moon className="h-[18px] w-[18px]" />
                )}
              </button>

              {/* Webhook Settings Trigger */}
              <button
                type="button"
                onClick={openSettingsPanel}
                aria-label="Open Webhook Settings"
                title="Webhook Settings"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-transparent text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white dark:focus-visible:ring-teal-400"
              >
                <Settings className="h-[18px] w-[18px]" />
              </button>

              {/* New Chat Button */}
              <button
                type="button"
                onClick={() => setIsNewChatConfirmOpen(true)}
                aria-label="Start a new chat"
                className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E5E2DC] bg-white px-3 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E] dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white dark:focus-visible:ring-teal-400"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">New Chat</span>
              </button>
            </div>
          </header>

          {/* ================================================================
              COSMETIC PROGRESS HINT BAR
             ================================================================ */}
          <div
            aria-label="Conversation progress"
            className="flex shrink-0 items-center justify-between border-b border-[#EFECE6] bg-[#FAF9F6] px-4 py-2 text-xs text-slate-500 dark:border-slate-800/80 dark:bg-[#0E141B] dark:text-slate-400 sm:px-6"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-400 dark:text-slate-500">Step:</span>
              {(['Contact info', 'Property details', 'Done'] as const).map(
                (label, idx) => {
                  const isActive = currentProgressStep === idx;
                  const isCompleted = currentProgressStep > idx;
                  return (
                    <React.Fragment key={label}>
                      {idx > 0 && (
                        <span
                          aria-hidden="true"
                          className="text-slate-300 dark:text-slate-600"
                        >
                          →
                        </span>
                      )}
                      <span
                        className={
                          isActive
                            ? 'font-semibold text-[#0F766E] dark:text-teal-400'
                            : isCompleted
                              ? 'font-medium text-slate-700 dark:text-slate-300'
                              : 'text-slate-400 dark:text-slate-500'
                        }
                      >
                        {label}
                      </span>
                    </React.Fragment>
                  );
                }
              )}
            </div>
          </div>

          {/* ================================================================
              UNCONFIGURED WEBHOOK WARNING BANNER
             ================================================================ */}
          {!isWebhookConfigured && (
            <div
              role="alert"
              className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200 sm:px-6"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                  aria-hidden="true"
                />
                <span>
                  No{' '}
                  <strong>
                    {settings.mode === 'production' ? 'Production' : 'Test'}
                  </strong>{' '}
                  webhook URL configured. Add your n8n webhook URL to connect the
                  assistant.
                </span>
              </div>
              <button
                type="button"
                onClick={openSettingsPanel}
                className="shrink-0 whitespace-nowrap rounded-md bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
              >
                Configure Webhook
              </button>
            </div>
          )}

          {/* ================================================================
              MESSAGE LIST
             ================================================================ */}
          <div
            role="log"
            aria-live="polite"
            aria-label="Chat messages"
            className="flex-1 space-y-5 overflow-y-auto px-4 py-6 sm:px-6"
          >
            {messages.map((msg, index) => {
              const isUser = msg.role === 'user';
              const isError = msg.role === 'error';

              return (
                <motion.div
                  key={msg.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                  className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`flex max-w-[88%] items-end gap-2.5 sm:max-w-[76%] ${
                      isUser ? 'flex-row-reverse' : 'flex-row'
                    }`}
                  >
                    {/* Assistant / Error Avatar */}
                    {!isUser && (
                      <div
                        aria-hidden="true"
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border ${
                          isError
                            ? 'border-red-200 bg-red-50 text-red-600 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-400'
                            : 'border-[#E5E2DC] bg-[#F7F6F2] text-[#0F766E] dark:border-slate-700 dark:bg-slate-800 dark:text-teal-400'
                        }`}
                      >
                        {isError ? (
                          <AlertCircle className="h-4 w-4" />
                        ) : (
                          <Home className="h-4 w-4" />
                        )}
                      </div>
                    )}

                    {/* Message Bubble */}
                    {isError ? (
                      <div className="rounded-2xl rounded-bl-sm border border-red-200 bg-red-50 px-4 py-3 text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
                        <p className="text-sm font-medium leading-relaxed">
                          {msg.content}
                        </p>
                        {msg.failedPayloadText && (
                          <div className="mt-2.5 flex items-center gap-2">
                            <button
                              type="button"
                              disabled={isSending}
                              onClick={() =>
                                void sendMessage(msg.failedPayloadText!, {
                                  skipUserBubble: true,
                                  replaceErrorId: msg.id,
                                })
                              }
                              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-red-500 dark:hover:bg-red-400 dark:text-slate-950"
                            >
                              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Retry</span>
                            </button>
                          </div>
                        )}
                      </div>
                    ) : isUser ? (
                      <div className="rounded-2xl rounded-br-sm bg-[#0F766E] px-4 py-3 text-[15px] leading-relaxed text-white shadow-xs dark:bg-teal-600">
                        <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                      </div>
                    ) : (
                      <div className="rounded-2xl rounded-bl-sm border border-[#E5E2DC] bg-[#F7F6F2] px-4 py-3 text-slate-900 dark:border-slate-800 dark:bg-slate-800/80 dark:text-slate-100">
                        <FormattedMessageContent content={msg.content} />
                      </div>
                    )}
                  </div>

                  {/* Timestamp */}
                  <span
                    className={`mt-1.5 text-[11px] tabular-nums text-slate-400 dark:text-slate-500 ${
                      isUser ? 'pr-1' : 'pl-11'
                    }`}
                  >
                    {formatTime(msg.timestamp)}
                  </span>

                  {/* Quick-Reply Chips under initial welcome message */}
                  {index === 0 && showQuickReplies && (
                    <div
                      className="mt-3 flex flex-wrap gap-2 pl-10"
                      aria-label="Quick reply suggestions"
                    >
                      {QUICK_REPLIES.map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          disabled={isSending}
                          onClick={() => void sendMessage(chip)}
                          className="inline-flex min-h-10 items-center whitespace-nowrap rounded-xl border border-[#D8D4CB] bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-[#0F766E] hover:bg-[#0F766E]/5 hover:text-[#0F766E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E] disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200 dark:hover:border-teal-400 dark:hover:bg-teal-950/40 dark:hover:text-teal-300"
                        >
                          {chip}
                        </button>
                      ))}
                    </div>
                  )}
                </motion.div>
              );
            })}

            {/* Typing Indicator */}
            {isSending && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.15 }}
                className="flex items-end gap-2.5"
                aria-label="Assistant is typing"
              >
                <div
                  aria-hidden="true"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F2] text-[#0F766E] dark:border-slate-700 dark:bg-slate-800 dark:text-teal-400"
                >
                  <Home className="h-4 w-4" />
                </div>
                <div className="flex h-10 items-center gap-1.5 rounded-2xl rounded-bl-sm border border-[#E5E2DC] bg-[#F7F6F2] px-4 dark:border-slate-800 dark:bg-slate-800/80">
                  <span
                    className="animate-typing-dot h-2 w-2 rounded-full bg-slate-400 dark:bg-slate-500"
                    style={{ animationDelay: '0ms' }}
                  />
                  <span
                    className="animate-typing-dot h-2 w-2 rounded-full bg-slate-400 dark:bg-slate-500"
                    style={{ animationDelay: '180ms' }}
                  />
                  <span
                    className="animate-typing-dot h-2 w-2 rounded-full bg-slate-400 dark:bg-slate-500"
                    style={{ animationDelay: '360ms' }}
                  />
                </div>
              </motion.div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* ================================================================
              BOTTOM INPUT BAR
             ================================================================ */}
          <footer className="shrink-0 border-t border-[#E5E2DC] bg-white px-4 pt-3 pb-3.5 dark:border-slate-800 dark:bg-[#111820] sm:px-6">
            <form onSubmit={handleFormSubmit} className="flex items-end gap-2.5">
              <div className="relative flex-1">
                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  onKeyDown={handleTextareaKeyDown}
                  placeholder="Tell me about your property (address, bedrooms, expected price)..."
                  aria-label="Message input"
                  className="block max-h-[140px] min-h-[44px] w-full resize-none rounded-xl border border-[#D8D4CB] bg-[#FAF9F6] px-4 py-2.5 text-[15px] leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20 dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-teal-400 dark:focus:bg-slate-900 dark:focus:ring-teal-400/20"
                />
              </div>

              <button
                type="submit"
                disabled={isSending || !inputValue.trim()}
                aria-label="Send message"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0F766E] text-white transition-colors hover:bg-[#0D655E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500 dark:bg-teal-600 dark:hover:bg-teal-500 dark:focus-visible:ring-teal-400 dark:focus-visible:ring-offset-[#111820] dark:disabled:bg-slate-800 dark:disabled:text-slate-600 sm:w-auto sm:gap-2 sm:px-4"
              >
                <Send className="h-[18px] w-[18px]" aria-hidden="true" />
                <span className="hidden text-sm font-semibold sm:inline">Send</span>
              </button>
            </form>

            <div className="mt-2.5 flex items-center justify-center gap-1.5 text-center text-[12px] text-slate-500 dark:text-slate-400">
              <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Your information is kept private and secure.</span>
            </div>
          </footer>
        </main>
      </div>

      {/* ====================================================================
          WEBHOOK SETTINGS SLIDE-OVER PANEL
         ==================================================================== */}
      <AnimatePresence>
        {isSettingsOpen && (
          <div
            className="fixed inset-0 z-40 flex justify-end"
            role="dialog"
            aria-modal="true"
            aria-labelledby="webhook-settings-title"
          >
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => setIsSettingsOpen(false)}
              className="fixed inset-0 bg-slate-950/50 backdrop-blur-[2px]"
            />

            {/* Slide-Over Sheet */}
            <motion.aside
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-[#E5E2DC] bg-white shadow-xl dark:border-slate-800 dark:bg-[#111820]"
            >
              {/* Drawer Header */}
              <div className="flex items-center justify-between border-b border-[#E5E2DC] px-6 py-4 dark:border-slate-800">
                <div>
                  <h2
                    id="webhook-settings-title"
                    className="font-display text-lg font-bold text-slate-900 dark:text-slate-50"
                  >
                    Webhook Settings
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Connect your n8n workflow endpoints
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsSettingsOpen(false)}
                  aria-label="Close Webhook Settings"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Drawer Form Body */}
              <form
                onSubmit={handleSaveSettings}
                className="flex flex-1 flex-col justify-between overflow-y-auto p-6"
              >
                <div className="space-y-6">
                  {/* Active Mode Segmented Control */}
                  <div>
                    <label className="mb-2 block text-sm font-semibold text-slate-800 dark:text-slate-200">
                      Active Mode
                    </label>
                    <div
                      role="radiogroup"
                      aria-label="Webhook active mode"
                      className="grid grid-cols-2 gap-1.5 rounded-xl border border-[#E5E2DC] bg-[#F7F6F2] p-1 dark:border-slate-800 dark:bg-slate-900"
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={draftMode === 'test'}
                        onClick={() => setDraftMode('test')}
                        className={`flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors ${
                          draftMode === 'test'
                            ? 'bg-white text-orange-700 shadow-xs dark:bg-slate-800 dark:text-orange-300'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                        }`}
                      >
                        <span
                          className={`h-2 w-2 rounded-full ${
                            draftMode === 'test' ? 'bg-orange-500' : 'bg-slate-400'
                          }`}
                          aria-hidden="true"
                        />
                        <span>Test</span>
                      </button>

                      <button
                        type="button"
                        role="radio"
                        aria-checked={draftMode === 'production'}
                        onClick={() => setDraftMode('production')}
                        className={`flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors ${
                          draftMode === 'production'
                            ? 'bg-white text-emerald-700 shadow-xs dark:bg-slate-800 dark:text-emerald-300'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                        }`}
                      >
                        <span
                          className={`h-2 w-2 rounded-full ${
                            draftMode === 'production' ? 'bg-emerald-500' : 'bg-slate-400'
                          }`}
                          aria-hidden="true"
                        />
                        <span>Production</span>
                      </button>
                    </div>
                  </div>

                  {/* Test Webhook URL */}
                  <div>
                    <label
                      htmlFor="test-webhook-url"
                      className="mb-1.5 block text-sm font-semibold text-slate-800 dark:text-slate-200"
                    >
                      Test Webhook URL
                    </label>
                    <input
                      id="test-webhook-url"
                      type="url"
                      value={draftTestUrl}
                      onChange={(e) => {
                        setDraftTestUrl(e.target.value);
                        if (urlErrors.testUrl) {
                          setUrlErrors((prev) => ({ ...prev, testUrl: undefined }));
                        }
                      }}
                      placeholder="https://your-n8n-instance/webhook-test/..."
                      className={`h-11 w-full rounded-xl border bg-[#FAF9F6] px-3.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 ${
                        urlErrors.testUrl
                          ? 'border-red-500 focus:border-red-500 focus:ring-red-500/20'
                          : 'border-[#D8D4CB] focus:border-[#0F766E] focus:ring-[#0F766E]/20 dark:border-slate-700 dark:focus:border-teal-400 dark:focus:ring-teal-400/20'
                      }`}
                    />
                    {urlErrors.testUrl && (
                      <p className="mt-1.5 text-xs font-medium text-red-600 dark:text-red-400">
                        {urlErrors.testUrl}
                      </p>
                    )}
                  </div>

                  {/* Production Webhook URL */}
                  <div>
                    <label
                      htmlFor="production-webhook-url"
                      className="mb-1.5 block text-sm font-semibold text-slate-800 dark:text-slate-200"
                    >
                      Production Webhook URL
                    </label>
                    <input
                      id="production-webhook-url"
                      type="url"
                      value={draftProductionUrl}
                      onChange={(e) => {
                        setDraftProductionUrl(e.target.value);
                        if (urlErrors.productionUrl) {
                          setUrlErrors((prev) => ({ ...prev, productionUrl: undefined }));
                        }
                      }}
                      placeholder="https://your-n8n-instance/webhook/..."
                      className={`h-11 w-full rounded-xl border bg-[#FAF9F6] px-3.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 ${
                        urlErrors.productionUrl
                          ? 'border-red-500 focus:border-red-500 focus:ring-red-500/20'
                          : 'border-[#D8D4CB] focus:border-[#0F766E] focus:ring-[#0F766E]/20 dark:border-slate-700 dark:focus:border-teal-400 dark:focus:ring-teal-400/20'
                      }`}
                    />
                    {urlErrors.productionUrl && (
                      <p className="mt-1.5 text-xs font-medium text-red-600 dark:text-red-400">
                        {urlErrors.productionUrl}
                      </p>
                    )}
                  </div>

                  {/* Helper Note */}
                  <div className="rounded-xl border border-[#E5E2DC] bg-[#FAF9F6] p-3.5 text-xs leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
                    <div className="flex items-start gap-2.5">
                      <Info
                        className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E] dark:text-teal-400"
                        aria-hidden="true"
                      />
                      <p>
                        In n8n, the Test URL works only while{' '}
                        <span className="font-semibold text-slate-800 dark:text-slate-100">
                          &apos;Listen for test event&apos;
                        </span>{' '}
                        is active.
                      </p>
                    </div>
                  </div>

                  {/* Current Session Reference */}
                  <div className="border-t border-[#EFECE6] pt-4 dark:border-slate-800">
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Current Session ID
                    </p>
                    <p className="mt-1 truncate font-mono text-xs text-slate-700 dark:text-slate-300">
                      {sessionId}
                    </p>
                  </div>
                </div>

                {/* Drawer Footer Actions */}
                <div className="mt-8 flex flex-col gap-2.5 border-t border-[#E5E2DC] pt-5 dark:border-slate-800 sm:flex-row">
                  <button
                    type="button"
                    disabled={isTestingConnection}
                    onClick={() => void handleTestConnection()}
                    className="inline-flex h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#D8D4CB] bg-white px-4 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <Wifi
                      className={`h-4 w-4 ${isTestingConnection ? 'animate-pulse' : ''}`}
                      aria-hidden="true"
                    />
                    <span>
                      {isTestingConnection ? 'Testing...' : 'Test Connection'}
                    </span>
                  </button>

                  <button
                    type="submit"
                    className="inline-flex h-11 flex-1 items-center justify-center whitespace-nowrap rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0D655E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E] dark:bg-teal-600 dark:hover:bg-teal-500"
                  >
                    Save
                  </button>
                </div>
              </form>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* ====================================================================
          NEW CHAT CONFIRMATION MODAL
         ==================================================================== */}
      <AnimatePresence>
        {isNewChatConfirmOpen && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="new-chat-dialog-title"
          >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              onClick={() => setIsNewChatConfirmOpen(false)}
              className="fixed inset-0 bg-slate-950/50 backdrop-blur-[2px]"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="relative z-10 w-full max-w-sm rounded-2xl border border-[#E5E2DC] bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-[#111820]"
            >
              <h2
                id="new-chat-dialog-title"
                className="font-display text-lg font-bold text-slate-900 dark:text-slate-50"
              >
                Start a new chat?
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                This will clear your current conversation history and generate a new
                session ID for your property inquiry.
              </p>
              <div className="mt-6 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsNewChatConfirmOpen(false)}
                  className="inline-flex h-10 items-center justify-center rounded-xl border border-[#D8D4CB] bg-white px-4 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmNewChat}
                  className="inline-flex h-10 items-center justify-center rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0D655E] dark:bg-teal-600 dark:hover:bg-teal-500"
                >
                  Start New Chat
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ====================================================================
          TOAST NOTIFICATIONS
         ==================================================================== */}
      <div
        aria-live="polite"
        aria-atomic="true"
        className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-full max-w-sm flex-col gap-2 pl-4 sm:right-6 sm:bottom-6"
      >
        <AnimatePresence>
          {toasts.map((toast) => (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: 12, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.97 }}
              transition={{ duration: 0.18 }}
              role="status"
              className="pointer-events-auto flex items-start gap-3 rounded-xl border border-[#E5E2DC] bg-white p-3.5 shadow-lg dark:border-slate-700 dark:bg-slate-900"
            >
              {toast.type === 'success' && (
                <CheckCircle2
                  className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
              )}
              {toast.type === 'error' && (
                <AlertCircle
                  className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400"
                  aria-hidden="true"
                />
              )}
              {toast.type === 'info' && (
                <Info
                  className="mt-0.5 h-5 w-5 shrink-0 text-[#0F766E] dark:text-teal-400"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {toast.title}
                </p>
                {toast.description && (
                  <p className="mt-0.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    {toast.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                aria-label="Dismiss notification"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
