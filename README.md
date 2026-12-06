# DynamicMeshGenerating

TypeScript と Three.js の `WebGPURenderer` を使い、数値で定義した形から GPU 上で毎フレームポリゴンメッシュを生成・描画するライブラリーの API 設計です。レイマーチング作品で見かける球の融合や穴あけを、Three.js のシーンに置ける三角形メッシュで表現します。現在は設計段階です。

## 概要

- **SDF の三角形化** — 球、箱、平面を寸法と合成順で定義し、指定範囲内で評価値がゼロになる面を GPU で三角形化します。形がつながったり分かれたりするときも、GPU が生成した頂点数で間接描画します。
- **高さ場の変形** — 波とハイトマップを使って、固定格子の頂点と法線を GPU 上で更新します。同じ高さの定義を水平な海と垂直な壁に使えます。
- **Three.js との統合** — どちらも `DynamicMeshGenerator` としてシーンに追加できます。毎フレーム `tick(timeSeconds)` を呼んで GPU に生成を指示し、その後に `renderer.render()` で三角形を描画します。

## インストール要件

初回リリースの完了条件に、GitHub リポジトリを指定して npm でインストールできることを含めます。以下は実装後のインストールコマンドです。

```sh
npm install github:Oshota501/DynamicMeshGenerating-1
```

## 目次

1. [形状データと SDF](docs/field.md) — 基本形状、変換、合成、単位、符号
2. [高さ場の API](docs/height-field.md) — 波の設定、ハイトマップの部分編集、壁と海の座標
3. [DynamicMeshGenerator の API](docs/dynamic-mesh.md) — 初期化、高さ場と SDF の生成方法、更新と解放
4. [SDF からのメッシュ生成](docs/sdf-mesh.md) — 3D 格子、三角形化、GPU バッファー、間接描画
5. [用途別の対応範囲](docs/use-cases.md) — 水面、草原、液体、煙や雲、メッシュ破壊
6. [npm 配布要件](docs/distribution.md) — GitHub からのインストール、パッケージ構成、受け入れ確認
7. [実装規約とサンプル要件](docs/development.md) — 英語の TSDoc／JSDoc、`index.ts`、実行可能なサンプル
