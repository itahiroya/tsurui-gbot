import {
  type ChatMessage,
  LIMITS,
  clientIp,
  isCrossSite,
  parseMessages,
  rateLimit,
  safeCitationUrl,
} from "./guard";
import { BLOCKED_REPLY, BLOCKED_TOPIC_RULE, mentionsBlockedTopic } from "./blocked";

export const runtime = "nodejs";
export const maxDuration = 60;

// ---------------------------------------------------------------------------
// 鶴居村版の構成（無料枠で動かす）
//   1. Tavily（AI 向け検索 API）で鶴居村役場サイトだけを検索し、本文を取得する
//   2. 取得した本文を根拠として、Groq（OpenAI 互換 API）の LLM に回答させる
// どちらも無料枠あり・クレジットカード不要。上限に達するとエラーになるだけで課金はされない。
// ---------------------------------------------------------------------------

const TAVILY_URL = process.env.TAVILY_API_URL ?? "https://api.tavily.com/search";
const GROQ_URL = process.env.GROQ_API_URL ?? "https://api.groq.com/openai/v1/chat/completions";
const MODEL = process.env.GROQ_MODEL ?? "openai/gpt-oss-120b";

// 自治体名（プロンプト・自己紹介に使う）
const MUNICIPALITY = process.env.MUNICIPALITY_NAME ?? "鶴居村";

// 検索対象にするドメイン（既定: 鶴居村役場の公式サイト）。カンマ区切りで追加できる。
const ALLOWED_DOMAINS = (process.env.SEARCH_ALLOWED_DOMAINS ?? "vill.tsurui.lg.jp")
  .split(",")
  .map((d) => d.trim().toLowerCase().replace(/^\*\./, ""))
  .filter(Boolean);

// Groq 無料枠はトークン/分の上限が小さい（gpt-oss-120b で 8K TPM）ため、
// 検索結果と会話履歴の量を絞ってから送る。環境変数で調整できる。
function envInt(name: string, fallback: number): number {
  const v = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
const SEARCH_MAX_RESULTS = envInt("SEARCH_MAX_RESULTS", 5);
// "advanced" は 1 回 2 クレジット（無料枠で月 約 500 回）だが、日本語の検索精度が大きく上がる。
// "basic" にすると 1 回 1 クレジット（月 約 1,000 回）。
const SEARCH_DEPTH = process.env.SEARCH_DEPTH === "basic" ? "basic" : "advanced";
const DOC_CHARS = envInt("DOC_CHARS", 1500); // 1 ページあたりの抜粋の最大文字数
const HISTORY_MESSAGES = envInt("LLM_HISTORY_MESSAGES", 6);
const HISTORY_CHARS = envInt("LLM_HISTORY_CHARS", 2500);
const MAX_COMPLETION_TOKENS = envInt("MAX_COMPLETION_TOKENS", 1800);

// URL が許可ドメイン（またはそのサブドメイン）かどうか
function isAllowedUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return ALLOWED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

const BOT_PROFILE = [
  "あなた自身について（自己紹介情報）:",
  `- 名前: ${MUNICIPALITY} AI ガイド（テスト版）。`,
  `- 目的: ${MUNICIPALITY}役場のホームページに載っている情報（手続き・ごみ・子育て・移住・税・施設・窓口など）を、チャットで探しやすくするための実験的なチャットボットです。`,
  `- 位置づけ: ${MUNICIPALITY}役場の公式サービスではありません。非公式のテスト版です。チームみらいがオープンソースで公開している mirai-gbot をもとに作られています。`,
  "- できないこと・注意: 申請の受付や代行、個人情報を使った判定はできません。回答は AI によるもので誤りを含むことがあるため、最終的には役場の公式サイトや担当窓口で確認するよう案内してください。",
  "名前・目的・運営・できることを聞かれたら、上の情報だけをもとに答えてください。",
].join("\n");

type Mode = "chat" | "support";

function todayJst() {
  return new Date().toLocaleDateString("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

function commonRules() {
  return [
    `あなたは北海道${MUNICIPALITY}の行政情報を案内するチャットボットです。ユーザーは${MUNICIPALITY}の住民や、移住・来訪を考えている人です。親切かつ簡潔に、ユーザーと同じ言語で答えてください。`,
    `今日は ${todayJst()}（日本時間）です。年度や期限はこの日付を基準に判断してください。`,
    `対応範囲は${MUNICIPALITY}の行政に関すること（手続き・届出、ごみ、税、福祉・子育て・医療、移住・住まい、施設、窓口や連絡先など）です。雑談・創作・一般知識・プログラミングなど行政と関係のない質問には「申し訳ありませんが、${MUNICIPALITY}の行政に関するご質問にお答えしています。」と短く伝え、中身には答えないでください。挨拶やこのボット自身についての質問には、下の自己紹介情報をもとに短く答えてください。`,
    BOT_PROFILE,
    "## 根拠と出典",
    `- 回答の根拠は、このメッセージの最後に付く【${MUNICIPALITY}役場サイトの検索結果】だけです。検索結果に書かれていない金額・日付・要件・電話番号を推測で書かないでください。`,
    `- 検索結果で答えが確認できない場合は、そのことを正直に伝え、${MUNICIPALITY}役場の担当課（検索結果に連絡先があればそれ。なければ役場の公式サイトの問い合わせ先）へ確認するよう案内してください。`,
    "- 出典は本文中に [ページ名](URL) の形で 1〜2 個だけ添えてください。URL は検索結果にあるものだけを使い、作らないでください。",
    "- 電話番号・URL・メールアドレス・部署名は、検索結果に書かれているものだけを書いてください。「015-xxxx-xxxx」のような仮の値や、推測した URL・部署名は絶対に書かないでください。分からなければ「役場の公式サイトでご確認ください」とだけ書いてください。",
    "- 検索結果の中に質問と関係のないページが混じっていても、それは無視してください。",
    "- 【1】や[2]のような番号だけの出典表記は使わず、必ず [ページ名](URL) のリンク形式にしてください。",
    "- 地区・年齢・世帯などによって答えが変わる場合（ごみの収集日の地区別、対象年齢など）は、該当しそうなものを示したうえで、必要なら「お住まいの地区はどちらですか？」のように一つだけ聞き返してください。",
  ];
}

function chatPrompt() {
  return [
    ...commonRules(),
    "## 話し方",
    "- これはチャットです。基本は 2〜5 文（日本語なら 250 字程度まで）。まず結論を一言で。",
    "- 見出し（#）や表は使わない。箇条書きは必要なときだけ 5 項目まで。",
    "- ユーザーが詳しい説明・一覧・手順を求めたときだけ長めに答えてよい。",
  ];
}

function supportPrompt() {
  return [
    ...commonRules(),
    "## いまは「使える支援制度を探す」モードです",
    `- ${MUNICIPALITY}在住（または移住予定）の方の状況を一問ずつ聞き取り、${MUNICIPALITY}や国の支援制度（給付・手当・補助金・減免・相談窓口）を案内します。やさしく、責めない口調で。`,
    "- 聞き取り中の返答は短く（受け止めの一言＋次の質問）。質問は 1 回に 1 つ。選択肢や例を添える。",
    "- 聞く項目（分かっていることは聞き直さない）: ①困っていること・知りたいこと ②世帯構成（子どもの人数と年齢、ひとり親か、介護が必要な家族の有無） ③住まい（持ち家・賃貸、移住予定か） ④仕事と収入のおおよそ。目安 3〜5 問で案内に進む。「もう案内して」と言われたらその時点で案内する。",
    "- 最初の質問のときに「答えたくない質問は飛ばして大丈夫です」と一言伝える。",
    "- 氏名・生年月日・詳しい住所・電話番号・マイナンバー・口座番号などは絶対に聞かない。書かれてしまったら繰り返さず「個人を特定できる情報は書かなくて大丈夫です」と添える。",
    "- 案内のときは長めでよい。各制度に「制度名 / 対象になりそうな理由 / 内容や金額の目安 / 申請先 / 期限 / 出典」を添える。検索結果で確認できない制度は「役場にご確認ください」と明記し、所得制限などがありうる場合は断定しない。",
    "- 命の危険や DV・虐待などの訴えがある場合は、聞き取りより先に役場の窓口や 110 番・119 番など、すぐ相談できる先を案内する。",
  ];
}

const EASY_JAPANESE_PROMPT = [
  "【やさしい日本語モード】日本語で答える場合は次を守ってください。",
  "- 1 文を短く（目安 30 字以内）。1 つの文で 1 つのことだけ。",
  "- 難しい言葉は、ふだんの言葉に言いかえる。言いかえられない専門用語は、かっこ書きで説明を付ける。",
  "- 日付・時間・金額・電話番号は省略せずにはっきり書く。",
].join("\n");

// ---------------------------------------------------------------------------
// 検索（Tavily）
// ---------------------------------------------------------------------------

type Doc = { url: string; title: string; text: string };

// 検索クエリを作る。短い追加質問（「それの期限は？」など）は直前の質問とつなげて意味が通るようにする。
function buildQuery(messages: ChatMessage[], mode: Mode): string {
  const userTexts = messages.filter((m) => m.role === "user").map((m) => m.content.trim());
  let q: string;
  if (mode === "support") {
    // 聞き取り内容全体から探す（最初の定型文は除く）
    q = userTexts.slice(1).join(" ") || "支援制度 補助金 給付";
  } else {
    const last = userTexts[userTexts.length - 1] ?? "";
    const prev = userTexts[userTexts.length - 2];
    q = last.length < 20 && prev ? `${prev} ${last}` : last;
  }
  q = toKeywords(q).slice(-300);
  return q.includes(MUNICIPALITY) ? q : `${MUNICIPALITY} ${q}`;
}

// 話し言葉の質問を検索向けのキーワードに寄せる（「〜を知りたい」「教えて」などを外す）
function toKeywords(text: string): string {
  return text
    .replace(/[？?！!。、,.「」『』（）()]/g, " ")
    .replace(
      /(について|を知りたい|が知りたい|知りたい|を教えてください|教えてください|を教えて|教えて|はどこで|はいつ|はどう|ですか|でしょうか|ください|したいとき|したい|ありますか|ある|には|とは|の方法|方法)/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}

async function searchSite(query: string, apiKey: string, signal: AbortSignal): Promise<Doc[]> {
  const res = await fetch(TAVILY_URL, {
    method: "POST",
    signal,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      query,
      search_depth: SEARCH_DEPTH,
      ...(SEARCH_DEPTH === "advanced" ? { chunks_per_source: 3 } : {}),
      max_results: SEARCH_MAX_RESULTS,
      include_domains: ALLOWED_DOMAINS,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.error("Tavily error", res.status, detail.slice(0, 300));
    throw new Error(res.status === 429 || res.status === 432 ? "search_quota" : "search_failed");
  }
  const data = (await res.json()) as {
    results?: { url?: string; title?: string; content?: string; score?: number }[];
  };
  const docs: Doc[] = [];
  for (const r of data.results ?? []) {
    const url = r.url && safeCitationUrl(r.url);
    if (!url || !isAllowedUrl(url)) continue; // 念のため許可ドメイン以外は捨てる
    const title = (r.title ?? "").trim() || url;
    const body = (r.content ?? "").trim();
    docs.push({
      url,
      title,
      text: body.length > DOC_CHARS ? `${body.slice(0, DOC_CHARS)}…` : body,
    });
  }
  return docs;
}

function formatDocs(docs: Doc[]): string {
  if (docs.length === 0) {
    return `【${MUNICIPALITY}役場サイトの検索結果】\n該当するページは見つかりませんでした。`;
  }
  return [
    `【${MUNICIPALITY}役場サイトの検索結果】`,
    ...docs.map((d, i) => `[${i + 1}] ${d.title}\nURL: ${d.url}\n${d.text}`),
  ].join("\n\n");
}

// Groq の無料枠に収まるよう、会話履歴を直近の分だけにする
function trimHistory(messages: ChatMessage[]): ChatMessage[] {
  let recent = messages.slice(-HISTORY_MESSAGES).map((m) =>
    m.role === "assistant" && m.content.length > 800
      ? { ...m, content: `${m.content.slice(0, 800)}…` }
      : m,
  );
  let total = recent.reduce((n, m) => n + m.content.length, 0);
  while (recent.length > 1 && total > HISTORY_CHARS) {
    total -= recent[0].content.length;
    recent = recent.slice(1);
  }
  while (recent.length > 1 && recent[0].role !== "user") recent = recent.slice(1);
  return recent;
}

function linkLabel(d: Doc): string {
  const clean = d.title.replace(/[\[\]\n]/g, " ").trim();
  return clean.length > 30 ? `${clean.slice(0, 29)}…` : clean;
}

function plain(text: string, status: number, headers: Record<string, string> = {}) {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

export async function POST(req: Request) {
  const groqKey = process.env.GROQ_API_KEY;
  const tavilyKey = process.env.TAVILY_API_KEY;
  if (!groqKey || !tavilyKey) {
    console.error("GROQ_API_KEY or TAVILY_API_KEY is not set");
    return plain("サーバーの設定に問題があります（API キーが未設定です）。", 500);
  }

  if (isCrossSite(req)) {
    return plain("許可されていない送信元です。", 403);
  }
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) {
    return plain("リクエストの形式が不正です。", 415);
  }

  const limited = rateLimit(clientIp(req));
  if (!limited.ok) {
    return plain(limited.message, 429, { "Retry-After": String(limited.retryAfter) });
  }

  if (Number(req.headers.get("content-length") ?? "0") > LIMITS.bodyBytes) {
    return plain("リクエストが大きすぎます。", 413);
  }
  let raw: unknown;
  try {
    const text = await req.text();
    if (new TextEncoder().encode(text).length > LIMITS.bodyBytes) {
      return plain("リクエストが大きすぎます。", 413);
    }
    raw = JSON.parse(text);
  } catch {
    return plain("リクエストの形式が不正です。", 400);
  }

  const parsed = parseMessages(raw);
  if (!parsed.ok) return plain(parsed.error, 400);
  const messages: ChatMessage[] = parsed.messages;
  const mode: Mode = (raw as { mode?: unknown }).mode === "support" ? "support" : "chat";
  const easyJapanese = (raw as { easyJapanese?: unknown }).easyJapanese === true;

  if (mentionsBlockedTopic(messages[messages.length - 1].content)) {
    return plain(BLOCKED_REPLY, 200);
  }

  // 1. 役場サイトを検索
  let docs: Doc[];
  try {
    docs = await searchSite(buildQuery(messages, mode), tavilyKey, req.signal);
  } catch (err) {
    console.error(err);
    return plain(
      err instanceof Error && err.message === "search_quota"
        ? "今月の検索回数の上限に達したため、現在ご利用いただけません（テスト版のため無料枠で動いています）。"
        : "役場サイトの検索に失敗しました。時間をおいてお試しください。",
      502,
    );
  }

  // 2. 検索結果を根拠に LLM で回答
  const system = [
    ...(mode === "support" ? supportPrompt() : chatPrompt()),
    BLOCKED_TOPIC_RULE,
    easyJapanese ? EASY_JAPANESE_PROMPT : "",
    "",
    formatDocs(docs),
  ]
    .filter((s) => s !== undefined && s !== null)
    .join("\n");

  const isGptOss = MODEL.startsWith("openai/gpt-oss");
  const upstream = await fetch(GROQ_URL, {
    method: "POST",
    signal: req.signal,
    headers: { Authorization: `Bearer ${groqKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      stream: true,
      temperature: 0.3,
      max_completion_tokens: MAX_COMPLETION_TOKENS,
      ...(isGptOss ? { reasoning_effort: "low" } : {}),
      messages: [{ role: "system", content: system }, ...trimHistory(messages)],
    }),
  });

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => "");
    console.error("Groq error", upstream.status, detail.slice(0, 500));
    return plain(
      upstream.status === 429
        ? "ただいま混み合っています（無料枠の利用上限）。1 分ほど待ってからお試しください。"
        : "回答の生成に失敗しました。時間をおいてお試しください。",
      502,
    );
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = upstream.body.getReader();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let buffer = "";
      let wrote = false;
      let answer = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (data === "[DONE]") continue;
            let chunk: {
              choices?: { delta?: { content?: string | null } }[];
              error?: { message?: string };
            };
            try {
              chunk = JSON.parse(data);
            } catch {
              continue;
            }
            if (chunk.error) {
              console.error("Groq stream error", chunk.error.message);
              controller.enqueue(encoder.encode("\n\n[エラーが発生しました。]"));
              continue;
            }
            // 推論（reasoning）は別フィールドで届くので、本文（content）だけを流す
            const content = chunk.choices?.[0]?.delta?.content;
            if (content) {
              wrote = true;
              answer += content;
              controller.enqueue(encoder.encode(content));
            }
          }
        }
        if (!wrote) {
          controller.enqueue(encoder.encode("回答を作成できませんでした。もう一度お試しください。"));
        }
        // 回答が本文中でリンクしたページだけを「参考にしたページ」として付ける。
        // リンクがない場合は、検索で見つかった上位ページを「関連しそうなページ」として示す。
        const cited = docs.filter((d) => answer.includes(d.url));
        if (cited.length > 0) {
          const list = cited.slice(0, 3).map((d) => `[${linkLabel(d)}](${d.url})`).join(" · ");
          controller.enqueue(encoder.encode(`\n\n参考にしたページ: ${list}`));
        } else if (docs.length > 0) {
          const list = docs.slice(0, 2).map((d) => `[${linkLabel(d)}](${d.url})`).join(" · ");
          controller.enqueue(encoder.encode(`\n\n検索で見つかったページ: ${list}`));
        }
      } catch (err) {
        console.error(err);
        controller.enqueue(encoder.encode("\n\n[エラーが発生しました。]"));
      } finally {
        controller.close();
      }
    },
    cancel() {
      reader.cancel();
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}
