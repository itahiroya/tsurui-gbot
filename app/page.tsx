"use client";

import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import { Markdown } from "./Markdown";
import { useSpeechRecognition } from "./useSpeechRecognition";
import { FuriganaContext, FuriganaText } from "./Furigana";

const FURIGANA_KEY = "mirai-gbot:furigana";

type Message = { role: "user" | "assistant"; content: string; error?: boolean };
// "chat": 通常の行政相談 / "support": 使える支援制度を探す（AI インタビュー）
type Mode = "chat" | "support";

// 元にしたオープンソース（チームみらい mirai-gbot）と、鶴居村役場の公式サイト
const ORIGINAL_REPO_URL = "https://github.com/team-mirai/mirai-gbot";
const OFFICIAL_SITE_URL = "https://www.vill.tsurui.lg.jp/";
// 改変後のソースコードの公開先（AGPL のため公開が必要）。Vercel の環境変数で設定する
const SOURCE_URL = process.env.NEXT_PUBLIC_SOURCE_URL || ORIGINAL_REPO_URL;

const SUPPORT_START ="使える支援制度を探したいです。";

// トップの質問欄のプレースホルダーに順番に表示する質問の例。
// どんなことを聞けばよいかの手がかりになるよう、身近な行政手続きを選んでいる。
const EXAMPLE_QUESTIONS = [
  "ごみの収集日はいつ？",
  "移住したいときの支援制度は？",
  "住民票はどこで取れる？",
  "子育てで使える補助は？",
  "粗大ごみの出し方を教えて",
  "役場の開庁時間は？",
];
const PLACEHOLDER_INTERVAL_MS = 4000;

// 文字サイズ（html 要素の data-font-size 属性で切り替え。DADS の文字サイズは rem 指定なので追従する）
const FONT_SIZES = [
  { value: "normal", label: "標準" },
  { value: "large", label: "大" },
  { value: "xlarge", label: "特大" },
] as const;
type FontSize = (typeof FONT_SIZES)[number]["value"];

// 設定はブラウザに保存する（layout.tsx の初期化スクリプトと同じキー）
const FONT_SIZE_KEY = "mirai-gbot:font-size";
const EASY_JAPANESE_KEY = "mirai-gbot:easy-japanese";

function isFontSize(v: string | null): v is FontSize {
  return FONT_SIZES.some((f) => f.value === v);
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // プライベートモード等で保存できなくても動作は続ける
  }
}

const GREETINGS: [string, string][] = [
  ["こんにちは", "。"],
  ["ようこそ鶴居村へ", "。"],
  ["Hello", "."],
  ["你好", "。"],
  ["안녕하세요", "."],
  ["Xin chào", "."],
  ["Olá", "."],
];

const SUGGESTIONS = [
  "ごみの分別と収集日を知りたい",
  "鶴居村に移住したいときの支援制度は？",
  "子育て世帯が使える支援は？",
  "引っ越してきたときの手続きは？",
];

export default function Home() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [greeting, setGreeting] = useState(0);
  const [exampleIndex, setExampleIndex] = useState(0);
  const [mode, setMode] = useState<Mode>("chat");
  const [furigana, setFurigana] = useState(false);
  const [fontSize, setFontSize] = useState<FontSize>("normal");
  const [easyJapanese, setEasyJapanese] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  // 振り仮名の設定はブラウザごとに記憶する（読めない環境でも動作には影響しない）
  useEffect(() => {
    try {
      if (localStorage.getItem(FURIGANA_KEY) === "on") setFurigana(true);
    } catch {}
  }, []);

  function toggleFurigana() {
    const next = !furigana;
    setFurigana(next);
    try {
      localStorage.setItem(FURIGANA_KEY, next ? "on" : "off");
    } catch {}
  }
  const inChat = messages.length > 0;
  // 音声入力開始時点で入力欄にあったテキスト（認識結果はこの後ろに追記する）
  const voiceBaseRef = useRef("");
  const speech = useSpeechRecognition((transcript) => {
    setInput(voiceBaseRef.current + transcript);
  });

  function toggleVoiceInput() {
    if (speech.listening) {
      speech.stop();
    } else {
      voiceBaseRef.current = input;
      speech.start();
    }
  }

  // トップ画面で入力が空のあいだだけ、質問例を一定間隔で切り替える
  useEffect(() => {
    if (inChat || input || loading) return;
    const id = setInterval(
      () => setExampleIndex((i) => (i + 1) % EXAMPLE_QUESTIONS.length),
      PLACEHOLDER_INTERVAL_MS,
    );
    return () => clearInterval(id);
  }, [inChat, input, loading]);

  // 保存済みの設定を復元（SSR とのずれを避けるためマウント後に読む）
  useEffect(() => {
    try {
      const f = localStorage.getItem(FONT_SIZE_KEY);
      if (isFontSize(f)) setFontSize(f);
      setEasyJapanese(localStorage.getItem(EASY_JAPANESE_KEY) === "true");
    } catch {
      // 読めなければ既定値のまま
    }
  }, []);

  function changeFontSize(value: FontSize) {
    setFontSize(value);
    document.documentElement.dataset.fontSize = value;
    save(FONT_SIZE_KEY, value);
  }

  function changeEasyJapanese(value: boolean) {
    setEasyJapanese(value);
    save(EASY_JAPANESE_KEY, String(value));
  }

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    if (inChat) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setGreeting((g) => (g + 1) % GREETINGS.length), 2600);
    return () => clearInterval(id);
  }, [inChat]);

  // 支援制度探しモードを新しい会話として始める（それまでの相談内容は送らない）
  function startSupport() {
    if (loading) return;
    setMode("support");
    send(SUPPORT_START, [], "support");
  }

  async function send(rawText: string, prev: Message[] = messages, currentMode: Mode = mode) {
    const text = rawText.trim();
    if (!text || loading) return;
    speech.cancel();

    const history: Message[] = [
      ...prev.filter((m) => !m.error),
      { role: "user", content: text },
    ];
    setMessages([...history, { role: "assistant", content: "" }]);
    setInput("");
    setLoading(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: history.slice(-20).map(({ role, content }) => ({ role, content })),
          mode: currentMode,
          easyJapanese,
        }),
      });

      if (!res.ok || !res.body) {
        throw new Error(await res.text());
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let reply = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        reply += decoder.decode(value, { stream: true });
        setMessages([...history, { role: "assistant", content: reply }]);
      }
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "エラーが発生しました。";
      setMessages([...history, { role: "assistant", content: msg, error: true }]);
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    send(input);
  }

  function reset() {
    if (loading) return;
    speech.cancel();
    setMode("chat");
    setMessages([]);
    setInput("");
    window.scrollTo({ top: 0 });
  }

  const brand = (
    <button type="button" className="brand" onClick={reset} aria-label="鶴居村 AI ガイド トップに戻る">
      <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
        <circle cx="16" cy="16" r="16" fill="currentColor" />
        <path
          d="M21.66 10.34A8 8 0 1 0 24 16H17"
          fill="none"
          stroke="#ffffff"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="brand-name">
        鶴居村 AI ガイド
        <small>非公式テスト版</small>
      </span>
    </button>
  );

  const furiganaToggle = (
    <button
      type="button"
      role="switch"
      aria-checked={furigana}
      className="furigana-toggle"
      onClick={toggleFurigana}
    >
      <span className="furigana-toggle-label">
        <ruby>
          振<rp>(</rp><rt>ふ</rt><rp>)</rp>
        </ruby>
        り
        <ruby>
          仮名<rp>(</rp><rt>がな</rt><rp>)</rp>
        </ruby>
      </span>
      <span className="furigana-toggle-track" aria-hidden="true">
        <span className="furigana-toggle-thumb" />
      </span>
      <span className="furigana-toggle-state" aria-hidden="true">
        {furigana ? "オン" : "オフ"}
      </span>
    </button>
  );

  const withFurigana = (node: ReactNode) => (
    <FuriganaContext.Provider value={furigana}>{node}</FuriganaContext.Provider>
  );

  // 表示設定（文字サイズ・やさしい日本語）。トップとチャット画面のヘッダー下に出す
  const settings = (
    <div className="settings">
      <div className="font-size" role="group" aria-label="文字サイズ">
        <span className="settings-label" aria-hidden="true">
          文字サイズ
        </span>
        {FONT_SIZES.map((f) => (
          <button
            key={f.value}
            type="button"
            className="toggle"
            aria-pressed={fontSize === f.value}
            onClick={() => changeFontSize(f.value)}
          >
            {f.label}
          </button>
        ))}
      </div>
      <label className="easy-japanese">
        <input
          type="checkbox"
          checked={easyJapanese}
          onChange={(e) => changeEasyJapanese(e.target.checked)}
        />
        やさしい日本語
      </label>
    </div>
  );

  if (!inChat) {
    return withFurigana(
      <div className={`landing${furigana ? " furigana-on" : ""}`}>
        <div className="landing-notice">
          <FuriganaText text="鶴居村役場の公式サービスではありません。役場ホームページの情報を AI が探して答える、非公式のテスト版です。正式な手続きは " />
          <a href={OFFICIAL_SITE_URL} target="_blank" rel="noopener noreferrer">
            <FuriganaText text="鶴居村役場の公式サイト" />
          </a>
          <FuriganaText text=" や担当窓口でご確認ください。" />
          <p className="landing-notice-prototype">
            <FuriganaText text="チームみらいが公開している " />
            <a href={ORIGINAL_REPO_URL} target="_blank" rel="noopener noreferrer">
              mirai-gbot
            </a>
            <FuriganaText text=" をもとに作っています（" />
            <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">
              <FuriganaText text="ソースコード" />
            </a>
            <FuriganaText text="）。" />
          </p>
        </div>

        <header className="header">
          <div className="header-inner">
            {brand}
            {furiganaToggle}
          </div>
          {settings}
        </header>

        <main>
          <section className="hero" aria-labelledby="hero-title">
            <div className="hero-inner">
              <h1 id="hero-title" className="hello">
                <span key={greeting} className="hello-word">
                  {GREETINGS[greeting][0]}
                  {GREETINGS[greeting][1]}
                </span>
              </h1>
              <p className="hero-lead">
                <FuriganaText text="鶴居村の手続きや暮らしについて、何をお知りになりたいですか？" />
              </p>

              <form className="ask" onSubmit={handleSubmit}>
                <label htmlFor="ask-input" className="visually-hidden">
                  相談したい内容
                </label>
                <input
                  id="ask-input"
                  className="text-field ask-field"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={
                    speech.listening ? "お話しください…" : `例：${EXAMPLE_QUESTIONS[exampleIndex]}`
                  }
                  autoFocus
                  autoComplete="off"
                  maxLength={2000}
                />
                {speech.supported && (
                  <button
                    type="button"
                    className={`mic${speech.listening ? " listening" : ""}`}
                    onClick={toggleVoiceInput}
                    disabled={loading}
                    aria-label={speech.listening ? "音声入力を停止" : "音声で入力"}
                    aria-pressed={speech.listening}
                    title={speech.listening ? "音声入力を停止" : "音声で入力"}
                  >
                    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                      <path
                        fill="currentColor"
                        d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"
                      />
                    </svg>
                  </button>
                )}
                <button type="submit" className="button-primary ask-button" disabled={!input.trim()}>
                  聞いてみる
                </button>
              </form>
              {speech.error && (
                <p className="voice-error ask-voice-error" role="alert">
                  {speech.error}
                </p>
              )}

              <div className="suggestions">
                <p className="suggestions-label">
                  <FuriganaText text="よくある質問" />
                </p>
                <ul>
                  {SUGGESTIONS.map((s) => (
                    <li key={s}>
                      <button type="button" className="chip" onClick={() => send(s)}>
                        <FuriganaText text={s} />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="support-cta">
                <button type="button" className="support-button" onClick={startSupport}>
                  <FuriganaText text="使える支援制度を探す" />
                </button>
                <p>
                  <FuriganaText text="いくつかの質問にお答えいただくと、鶴居村や国の制度から利用できそうな支援をご案内します。" />
                </p>
              </div>
            </div>
          </section>
        </main>

        <footer className="footer">
          <div className="section-inner">
            <FuriganaText text="鶴居村役場ホームページの公開情報をもとに回答します（非公式テスト版）。" />
            <br />
            <FuriganaText text="AI の回答には誤りが含まれる場合があります。個人情報は入力しないでください。" />
          </div>
        </footer>
      </div>
    );
  }

  return withFurigana(
    <div className={`container${furigana ? " furigana-on" : ""}`}>
      <header className="header">
        <div className="header-inner chat-header">
          {brand}
          {mode === "support" && <span className="mode-badge">支援制度を探す</span>}
          {furiganaToggle}
          <button type="button" className="button-secondary" onClick={reset} disabled={loading}>
            新しい相談
          </button>
        </div>
        {settings}
      </header>

      <main className="messages" aria-label="会話">
        <div className="messages-inner" aria-live="polite">
          {messages.map((m, i) => (
            <div
              key={i}
              className={`message ${m.role}${m.error ? " error" : ""}`}
            >
              {m.role === "assistant" && (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="avatar" src="/bot-avatar.svg" alt="" width={40} height={40} />
              )}
              <div className="message-body">
                <span className="message-label">
                  {m.role === "user" ? "あなた" : m.error ? "エラー" : "鶴居村 AI ガイド"}
                </span>
                {/* 生成中のメッセージは文字列が変わり続けるため、完了してから振り仮名を付ける */}
                <FuriganaContext.Provider
                  value={furigana && !(loading && i === messages.length - 1)}
                >
                  <div className="bubble" role={m.error ? "alert" : undefined}>
                    {m.role === "assistant" && m.content && !m.error ? (
                      <Markdown text={m.content} />
                    ) : m.content ? (
                      <FuriganaText text={m.content} />
                    ) : loading ? (
                      <span className="typing">回答を作成中…</span>
                    ) : (
                      ""
                    )}
                  </div>
                </FuriganaContext.Provider>
              </div>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>
      </main>

      <form className="composer" onSubmit={handleSubmit}>
        <div className="composer-inner">
          <label htmlFor="message-input" className="visually-hidden">
            メッセージ
          </label>
          <input
            id="message-input"
            className="text-field"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              speech.listening
                ? "お話しください…"
                : mode === "support"
                  ? "状況を入力（個人情報は不要です）"
                  : "続けて質問する"
            }
            disabled={loading}
            autoComplete="off"
            maxLength={2000}
            autoFocus
          />
          {speech.supported && (
            <button
              type="button"
              className={`mic${speech.listening ? " listening" : ""}`}
              onClick={toggleVoiceInput}
              disabled={loading}
              aria-label={speech.listening ? "音声入力を停止" : "音声で入力"}
              aria-pressed={speech.listening}
              title={speech.listening ? "音声入力を停止" : "音声で入力"}
            >
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"
                />
              </svg>
            </button>
          )}
          <button type="submit" className="button-primary" disabled={loading || !input.trim()}>
            送信
          </button>
        </div>
      </form>
      {speech.error && (
        <p className="voice-error" role="alert">
          {speech.error}
        </p>
      )}
    </div>
  );
}
