# UI Local Test Console

`Playwright + Ollama(Qwen3.5)` を、1コマンド起動してブラウザから実行できる構成です。

## 要点

- `make up` で Web サーバー起動
- 起動時に Ollama (`ollama serve`) の自動起動を試行
- 起動時に Playwright Chromium と Ollama モデル (`qwen3.5:9b`) の確認/自動準備
- Web UI から
  - 非エンジニア向けフォーム入力（確認URL、テスト指示）
  - Ollamaを使ったエージェントループで自律テスト実行
  - 実行ログ確認
  - レポート表示
- テスト過程/結果のスクリーンショット・JSON結果・HTML/JUnitレポートを保存

## セットアップ

```bash
make install
```

必要条件:

- Node.js 18+
- `ollama` コマンドが利用可能
- `qwen3.5` 系モデルを利用できる状態

例:

```bash
ollama pull qwen3.5:9b
```

## 起動

```bash
make up
```

`npm start` でも同じ動作（=`make up`）で起動できます。

ブラウザを自動で開く場合:

```bash
make up-open
```

`up-open` は macOS(`open`) / Linux(`xdg-open`) を自動判定します。

## 使い方

1. `http://localhost:3100` を開く
2. 「確認URL」と「テスト指示」を入力
3. `自律テストを実行` を押す
4. 実行ログと `実行サマリー(JSON)を開く` で結果確認

## 生成物

- スクリーンショット: `artifacts/screenshots/`
- JSON結果: `artifacts/results/`
- HTMLレポート: `artifacts/report/html/`
- JUnit: `artifacts/report/junit.xml`
