# 鶴居村 AI ガイド（非公式テスト版）

鶴居村役場ホームページ（vill.tsurui.lg.jp）の情報を AI が検索して答える、**非公式のテスト版**チャットボットです。鶴居村役場の公式サービスではありません。

チームみらいがオープンソース（AGPL-3.0）で公開している [mirai-gbot](https://github.com/team-mirai/mirai-gbot) をもとに、次の点を改変しています。

- **無料枠で動く構成に変更**: OpenRouter（有料）の代わりに、検索は [Tavily](https://tavily.com/)（月 1,000 検索まで無料）、AI は [Groq](https://groq.com/)（無料枠あり）を使用。どちらもクレジットカード不要で、上限に達するとエラーで止まるだけで課金されません
- **検索対象を鶴居村役場サイトに限定**（`SEARCH_ALLOWED_DOMAINS` で変更可）
- 画面・プロンプト・よくある質問を鶴居村向けに変更。「支援制度を探す」も鶴居村の制度を優先して案内
- チームみらい固有の設定（回答しない人物、自動開発ワークフロー）を削除

## 仕組み

1. 質問を受けたら、Tavily で `vill.tsurui.lg.jp` だけを検索し、上位ページの本文を取得
2. 取得した本文だけを根拠に、Groq の LLM（既定 `openai/gpt-oss-120b`）が回答
3. 回答の末尾に「参考にしたページ」として役場サイトのリンクを表示

## 無料枠の目安

| サービス | 無料枠 | このボットでの目安 |
| --- | --- | --- |
| Tavily | 月 1,000 クレジット（基本検索 1 回 = 1） | 月 約 1,000 回の質問 |
| Groq（gpt-oss-120b） | 1 日 1,000 回・1 分 8,000 トークン | 1 分に 1〜2 回程度。混むと「1 分ほど待って」と表示 |
| Vercel Hobby | 無料（非商用利用が条件） | テスト公開には十分 |

## 公開手順（Vercel）

1. このリポジトリを GitHub に置く
2. [Groq](https://console.groq.com) と [Tavily](https://app.tavily.com) で API キーを取得
3. Vercel で **Add New → Project** からリポジトリを Import
4. **Environment Variables** に `GROQ_API_KEY`・`TAVILY_API_KEY`・`NEXT_PUBLIC_SOURCE_URL`（このリポジトリの URL）を設定して **Deploy**

ローカルで動かす場合は `cp .env.example .env.local` でキーを記入し、`npm install && npm run dev`。

## ライセンス

元の mirai-gbot と同じ [AGPL-3.0-or-later](LICENSE) です。改変版をネットワーク越しに提供する場合は、改変後のソースコードを利用者が入手できるようにする必要があります（画面の「ソースコード」リンクを `NEXT_PUBLIC_SOURCE_URL` で公開リポジトリに向けてください）。

---

以下は元の mirai-gbot の README です（OpenRouter に関する記述は鶴居村版には当てはまりません）。

# mirai-gbot

Next.js (App Router) + TypeScript のシンプルなチャットボット。[OpenRouter](https://openrouter.ai/) 経由で Claude を呼び出します。Vercel にそのままデプロイできます。

## ローカルで動かす

```bash
cp .env.example .env.local   # OPENROUTER_API_KEY を記入
npm install
npm run dev
```

http://localhost:3000 を開きます。

## Vercel にデプロイ

1. Vercel ダッシュボードで **Add New → Project** からこの GitHub リポジトリを Import
2. Framework Preset は自動で **Next.js** になります（設定変更不要）
3. **Environment Variables** に `OPENROUTER_API_KEY` を追加
4. **Deploy**

以降は `main` への push で本番、PR ごとにプレビューが自動デプロイされます。

## 構成

- `app/page.tsx` — チャット画面（クライアントコンポーネント）。画面上部で文字サイズ（標準・大・特大）と「やさしい日本語」モードを切り替えられます（設定はブラウザに保存）
- `app/useSpeechRecognition.ts` — ブラウザの Web Speech API による日本語の音声入力。対応ブラウザ（Chrome・Edge・Safari など）でのみ入力欄にマイクボタンが表示されます
- `app/api/chat/route.ts` — OpenRouter の Chat Completions API を呼び出し、テキストをストリーミング返却
- モデル: 既定は `openai/gpt-6-luna`（安価なモデル。入力 $0.10 / 出力 $0.50 per 1M tokens）。環境変数 `OPENROUTER_MODEL` で変更できます
- 振り仮名: 画面右上のスイッチで、漢字に振り仮名（HTML の `<ruby>` 要素）を付けて表示できます。読みは `app/api/furigana/route.ts` が形態素解析ライブラリ [kuromoji](https://github.com/takuyaa/kuromoji.js) で求めます（外部 API は使いません）
- 支援制度を探す（AI インタビュー）: 最初の画面の「使える支援制度を探す」ボタンで開始。ボットが困りごと・世帯構成・市区町村・収入の目安などを一問ずつ聞き取り、利用できそうな給付・手当・減免・貸付・相談窓口を、申請先・期限・出典つきで一覧表示します。氏名や詳しい住所などの個人情報は聞きません。API には `mode: "support"` を付けて送り、専用のシステムプロンプトに切り替えます
- 回答しない話題: 特定の人物（古川碧）についての質問には答えません。最新のユーザー発言に名前（漢字・かな・ローマ字の表記ゆれを含む）が含まれていれば LLM を呼ばずに定型の断り文を返し、代名詞などで間接的に指す質問はシステムプロンプトで断らせます（`app/api/chat/blocked.ts`）
- Web 検索: OpenRouter の web プラグインで最新情報を検索した上で回答します。検索対象は政府・自治体の公式ドメイン（`go.jp` / `lg.jp` とそのサブドメイン）だけに限定しており、それ以外のサイトは検索・出典表示の対象になりません。対象ドメインは `SEARCH_ALLOWED_DOMAINS`（カンマ区切り）で変更できます。参照したページは回答末尾に出典として表示されます。`OPENROUTER_WEB_SEARCH=false` で無効化できます（検索 1 回あたり追加コストがかかります）

## セキュリティ

アプリ側で行っている対策:

- `/api/chat` の入力検証: 文字列以外の content を拒否、1 メッセージ 2000 文字・履歴 20 件・本文 64KB まで（下記「不正利用・コスト対策」の環境変数で変更可）
- IP ごとの簡易レート制限（既定 10 回/分・100 回/日）
- 他サイトからのブラウザ経由の呼び出し（`Sec-Fetch-Site: cross-site` / Origin 不一致）を拒否
- OpenRouter のエラー詳細はクライアントに返さずサーバーログのみに出す
- OpenRouter に `provider.data_collection: "deny"` を指定し、入力を学習・保存するプロバイダーを使わない
- CSP・`X-Frame-Options`・HSTS などのセキュリティヘッダー（`next.config.ts`）
- Markdown 表示は innerHTML を使わず、リンクは http(s)/mailto のみ許可

運用側で設定してください（コードでは防ぎきれないもの）:

- **OpenRouter の API キーに利用上限（クレジット上限）を設定**する。`/api/chat` は認証なしの公開エンドポイントなので、上限が最後の砦になります
- **Vercel Firewall でレート制限ルールを追加**する（例: `/api/chat` に IP あたり 10 回/分）。アプリ内のレート制限はインスタンスごとのメモリなので完全ではありません
- 必要なら Vercel の Bot Protection / Attack Challenge Mode を有効にする

## 不正利用・コスト対策

`/api/chat` は 1 回ごとに OpenRouter の従量課金が発生するため、次の制限を入れています（`app/api/chat/guard.ts`）。値は環境変数で変更でき、`0` で無効になります。

| 環境変数 | 既定値 | 内容 |
| --- | --- | --- |
| `RATE_LIMIT_PER_MINUTE` | 10 | IP あたり 1 分間のリクエスト上限。超えると 429 |
| `RATE_LIMIT_PER_DAY` | 100 | IP あたり 1 日のリクエスト上限。超えると 429 |
| `MAX_INPUT_CHARS` | 2000 | 1 メッセージの最大文字数。超えると 400 |
| `MAX_HISTORY_MESSAGES` | 20 | モデルに送る会話履歴の最大件数（古い分は切り捨て） |
| `MAX_HISTORY_CHARS` | 12000 | モデルに送る会話履歴の合計最大文字数（古い分は切り捨て） |

レート制限のカウンタはサーバーのメモリ上に持っているため、Vercel のように複数インスタンスで動く環境やコールドスタート後はカウントが分散・リセットされます。あくまで目安の上限なので、**確実な上限として OpenRouter 側でも利用上限を設定してください**。

### OpenRouter の利用上限を設定する

1. [OpenRouter の Keys ページ](https://openrouter.ai/settings/keys) で本番用の API キーを開き（または新しく作成し）、**Credit limit** に上限額（例: 月の予算）を設定する
2. 上限に達するとそのキーでのリクエストは失敗するので、ボットはエラーを返して止まり、それ以上は課金されない
3. 自動チャージ（Auto top-up）を使う場合は、チャージ額・上限も予算に合わせておく
4. [Activity ページ](https://openrouter.ai/activity) で利用状況を定期的に確認する

さらに強い対策が必要になった場合は、Vercel Firewall のレート制限ルールや Bot 対策（Attack Challenge Mode / BotID）、Cloudflare Turnstile の導入を検討してください。

## 自動開発（Claude Software Factory）

Issue に `ready` ラベルを付けると、Claude が自動で実装 → PR 作成 → レビュー → マージまで行います。コンフリクトした PR も Claude が自動で解決します。仕組みとセットアップ手順は [docs/software-factory.md](docs/software-factory.md) を参照してください。

## ライセンス

[GNU Affero General Public License v3.0 or later](LICENSE)（AGPL-3.0-or-later）で公開しています。

AGPL のため、このソフトウェアを改変してネットワーク越しにサービスとして提供する場合は、利用者に対して改変後のソースコードを入手できる手段を提供する必要があります。
