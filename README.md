# DynamicMeshGenerating

TypeScript と Three.js の `WebGPURenderer` を使い、数値で定義した形から GPU 上で毎フレームポリゴンメッシュを生成・描画するライブラリーです。レイマーチング作品で見かける球の融合や穴あけを、Three.js のシーンに置ける三角形メッシュで表現します。

| 波打つ海（`xz` 高さ場） | ハイトマップを編集する壁（`xy` 高さ場） | 融合・分離する二つの球（SDF） |
| --- | --- | --- |
| ![波打つ海](spec/images/sea.gif) | ![編集される壁](spec/images/wall.gif) | ![融合・分離する球](spec/images/spheres.gif) |

| ブラックホール（高さ場の降着円盤 + 重力レンズのレイトレース） | 波打つ床を転がる球（`DynamicMeshCollider` + 固定タイムステップの物理） |
| --- | --- |
| ![ブラックホール](spec/images/blackhole.gif) | ![波打つ床を転がる球](spec/images/physics.gif) |

| 風に揺れる 12,000 本の森（`DynamicInstances`、樹種 × LOD ごとに 1 描画命令） | 雨と、追いついた二滴の合体（GPU 更新のインスタンス + `fromSdf()` の局所メッシュ） |
| --- | --- |
| ![風に揺れる森](spec/images/forest.gif) | ![雨と二滴の合体](spec/images/rain.gif) |

| [夕暮れの湖（Mirror Lake）](examples/README.md#夕暮れの湖mirror-lake) — 波の法線で揺らす雪山と鳥居の映り込み |
| --- |
| ![雪山の前を鳥が横切り、夕日と鳥居が湖面で揺れる](spec/images/mirror-lake.gif) |

| [オーロラのフィヨルド（Aurora Fjord）](examples/README.md#オーロラのフィヨルドaurora-fjord) — `xy` 高さ場のオーロラのカーテン、`xz` 高さ場の湖面と雪山、`fromSdf()` の岩 |
| --- |
| ![オーロラのカーテンが雪山の上で折れ曲がりながら流れ、流れ星が横切り、湖面に映る](spec/images/aurora-fjord.gif) |

上の画像は `examples/` のサンプルを実際に WebGPU で描画したものです（[撮影方法](#readme-の画像を撮り直す)）。

## 概要

- **SDF の三角形化** — 球、箱、平面を寸法と合成順で定義し、指定範囲内で評価値がゼロになる面を GPU で三角形化します。形がつながったり分かれたりするときも、GPU が生成した頂点数で間接描画します。
- **高さ場の変形** — 波とハイトマップを使って、固定格子の頂点と法線を GPU 上で更新します。同じ高さの定義を水平な海と垂直な壁に使えます。
- **衝突判定** — `DynamicMeshCollider` が描画と同じ高さ場を CPU で評価し、球との接触点・法線・めり込み量・表面速度を返します。GPU から読み戻さずに、波打つ床の上で球を転がす物理を組めます（重力や摩擦などの更新は呼び出し側が行います）。
- **GPU インスタンシング** — `DynamicInstances` が多数の物体の ID・姿勢・状態を GPU に置き、TSL で書いた更新処理をインスタンスごとに並列で実行します。`createBatch()` のバッチは、ジオメトリとマテリアルを共有するインスタンスを 1 つのレンダーパスにつき 1 回の描画命令で描き、距離による LOD や画面外の除外も GPU で選びます（[詳細](spec/instancing.md)）。
- **Three.js との統合** — どちらも `DynamicMeshGenerator` としてシーンに追加できます。毎フレーム `tick(timeSeconds)` を呼んで GPU に生成を指示し、その後に `renderer.render()` で三角形を描画します。

## インストール

GitHub リポジトリを指定して npm でインストールします。インストール時に `prepare` が `dist/` をビルドします。

```sh
npm install three@0.187 github:Oshota501/DynamicMeshGenerating-1
```

```ts
import { DynamicMeshGenerator, type HeightProfile } from 'dynamic-mesh-generating'
```

- `three` と、その型定義 `@types/three` は peer dependency です（動作確認済み: どちらも 0.187）。配布する `.d.ts` が `three/webgpu` の型を参照するためです。npm 7 以降は peer dependency を自動でインストールするので、上のコマンドだけで TypeScript の `strict` な型チェックが通ります（`moduleResolution` は `nodenext` と `bundler` で確認済み）。
- peer dependency を自動でインストールしないパッケージマネージャーを使う場合や、アプリの `package.json` に型定義の版を明記したい場合は、`npm install -D @types/three@0.187` で追加してください。アプリの `@types/three` が `^0.187.0` の範囲外だと、npm は peer dependency の競合としてインストールを中止します。

## 使い方

`await renderer.init()` で WebGPU バックエンドを初期化してからメッシュを作り、毎フレーム `tick()` → `renderer.render()` の順で呼びます。

```ts
import { WebGPURenderer } from 'three/webgpu'
import { DynamicMeshGenerator, patchHeightMap, type HeightMap, type HeightProfile, type SdfNode } from 'dynamic-mesh-generating'

const renderer = new WebGPURenderer({ antialias: true })
await renderer.init() // scene / camera / ライトはアプリ側で用意します

// 海: 水平な固定格子に複数の波を重ねる
const profile: HeightProfile = {
  waves: [
    { amplitude: 0.35, wavelength: 3, direction: [1, 0], speed: 0.8 },
    { amplitude: 0.12, wavelength: 1, direction: [0, 1], speed: 0.4 },
  ],
}
const sea = new DynamicMeshGenerator({
  renderer,
  surface: { orientation: 'xz', size: [12, 12], segments: [96, 96] },
  profile,
  color: 0x176b87,
})

// 壁: 垂直な格子。ハイトマップの一部を書き換えて setProfile() で反映
const flat: HeightMap = { resolution: [3, 3], origin: [-6, -2], size: [12, 4], samples: [0, 0, 0, 0, 0, 0, 0, 0, 0] }
const wall = new DynamicMeshGenerator({
  renderer,
  surface: { orientation: 'xy', size: [12, 4], segments: [96, 32] },
  profile: { waves: [], heightMap: flat },
})
wall.position.set(0, 2, -6)
wall.setProfile({ waves: [], heightMap: patchHeightMap(flat, { start: [1, 1], size: [1, 1], samples: [0.6] }) })

// SDF: 二つの球を smoothUnion でつなぐ
const spheres = (half: number): SdfNode => ({
  kind: 'smoothUnion',
  radius: 0.24,
  a: { kind: 'transform', translation: [-half, 0, 0], child: { kind: 'sphere', radius: 0.65 } },
  b: { kind: 'transform', translation: [half, 0, 0], child: { kind: 'sphere', radius: 0.65 } },
})
const blob = DynamicMeshGenerator.fromSdf({
  renderer,
  field: spheres(0.6),
  bounds: { min: [-2, -1.25, -1.25], max: [2, 1.25, 1.25] },
  cells: [64, 40, 40],
  color: 0x91dc78,
})
blob.position.set(0, 1.5, 0)

scene.add(sea, wall, blob)
renderer.setAnimationLoop((timeMs) => {
  const t = timeMs / 1000
  blob.setField(spheres(0.85 + 0.35 * Math.sin(t))) // 数値だけの変更は uniform の更新で済みます
  sea.tick(t)
  wall.tick(t)
  blob.tick(t)
  renderer.render(scene, camera)
})
```

- 公開 API: `DynamicMeshGenerator`（`new` / `fromSdf` / `setProfile` / `setField` / `tick` / `sampleHeight` / `dispose`）、`patchHeightMap`、`DynamicMeshCollider`、`DynamicInstances`（`createBatch` / `update` / `select` / `tick` / `setInstance` / `reset` / `instanceNodes` / `dispose`）と `DynamicInstanceBatch`、型（`SdfNode`、`HeightProfile`、`InstanceFieldSpecs` など）。CPU で同じ式を評価する `evaluateSdf` / `evaluateHeight` と、検証関数 `validateSdfNode` / `validateHeightProfile` も公開しています。
- シェーダーから高さ場を読む: `mesh.sampleHeight(u, v)` が高さ・勾配・法線の TSL ノード（`Node<'float'>` など）を返します。草を地形に沿って置く、海を波の高さで塗り分けるといった処理を CPU への読み戻しなしで書けます（[詳細](spec/dynamic-mesh.md#シェーダーから高さを読む)）。
- 不正な値は `RangeError`、初期化前のレンダラー・WebGL バックエンド・解放済みメッシュへの操作は `Error` です。詳細は下の目次の各ドキュメントを参照してください。

## サンプル

`examples/` に WebGPU 対応ブラウザーで動く 10 のサンプルがあります。

```sh
npm install
npm run examples   # http://localhost:5173/ を開く
```

| サンプル | ページ | 期待する表示 |
| --- | --- | --- |
| テクスチャ画像なしの波打つ海 | `sea.html` | 4 つの波を重ねた水平な海。頂点と法線が毎フレーム更新され、照明で波の凹凸が動いて見える。 |
| ハイトマップを編集できる壁 | `wall.html` | 平らな壁に 1 秒ごとにブラシの編集が `patchHeightMap()` → `setProfile()` で反映され、編集した箇所だけ盛り上がる／へこむ。クリックで凸、Shift+クリックで凹を追加できる。 |
| 融合して分離する二つの球 | `spheres.html` | `fromSdf()` と `smoothUnion` による二つの球が近づいて一つの表面につながり、離れると再び二つに分かれる。 |
| ブラックホール | `blackhole.html` | シュワルツシルト・ブラックホールの影（事象の地平面）と、その周りを回る降着円盤。円盤の奥側が光の曲がりで影の上下に回り込んで見え、背景の星は影の周りで円弧状に引き伸ばされる。円盤のガス密度は `xz` 高さ場の `DynamicMeshGenerator` で毎フレーム生成する。 |
| 颯爽とした草原 | `grassland.html` | ハイトマップから生成した緑の丘を、風になびく草の葉が覆う。大気散乱の青空にボリュームの積雲が流れ、丘に雲の影を落とす。4K／8K の PNG を保存できる（[詳細](examples/README.md#草原のサンプル)）。 |
| 夕暮れの湖（Mirror Lake） | `mirror-lake.html` | 夕日を浴びた雪山と朱色の鳥居が湖に映り、波とともに揺れる。上空を鳥の群れが横切る。表示中の風景を PNG で保存できる（[詳細](examples/README.md#夕暮れの湖mirror-lake)）。 |
| オーロラのフィヨルド（Aurora Fjord） | `aurora-fjord.html` | 北極圏の夜。オーロラのカーテンが雪山の上でひだを作りながら流れ、横から見たひだほど明るく光る。赤い漁師小屋の窓明かりとともに湖面に映り、ときどき流れ星が横切る。カーテンも湖面も山も `DynamicMeshGenerator` の高さ場、水際の岩は `fromSdf()`（[詳細](examples/README.md#オーロラのフィヨルドaurora-fjord)）。 |
| 波打つ床を転がる球 | `physics.html` | `DynamicMeshCollider` が床と同じ高さ場から接触を計算し、球が弾んで傾きに沿って転がり、うねりに押し上げられる（[詳細](spec/collision.md#サンプル)）。 |
| 風に揺れる森 | `forest.html` | 高さ場の地形に 12,000 本の針葉樹と広葉樹が立ち、進んでくる突風で揺れる。揺れの状態は GPU 上で更新し、影も一緒に揺れる。樹種 2 × LOD 2 の 4 バッチがそれぞれ 1 つのレンダーパスにつき 1 回の描画命令で描かれ、右上に本数・LOD・描画命令の数・影・解像度・フレーム時間・GPU を表示する（[詳細](examples/README.md#森のサンプル)）。 |
| 雨と二滴の合体 | `rain.html` | 弱い重力で落下速度の異なる 2 万粒の雨が GPU で更新され、近くは球、遠くは細い筋で描かれる。手前では速い粒が遅い粒に追いつき、二滴の周りだけを `fromSdf()` と `smoothUnion` で三角形化して一滴に丸め、そのまま画面外へ落ちていく（[詳細](examples/README.md#雨のサンプル)）。 |

対応ブラウザー: WebGPU が有効なブラウザー（Chrome / Edge 113 以降、Safari 26 以降、Firefox 141 以降の Windows 版など）。WebGPU が使えない場合はページにメッセージを表示します。URL に `?t=2` のように時刻を付けると、その時刻で止まった状態を表示します。

## 開発

```sh
npm run typecheck   # 型チェック（src / examples / test）
npm test            # 単体テスト（Vitest、CPU 側の検証・評価）
npm run test:gpu    # 実際のコンピュートシェーダーを動かして GPU の出力を読み戻す検証
npm run build       # dist/ に ESM と .d.ts を出力
npm run test:package  # npm pack した配布物を空のプロジェクトにインストールし、公開 API を型チェック
```

`npm run test:gpu` はヘッドレス Chrome の WebGPU（SwiftShader によるソフトウェア実装）で動くため、GPU のない環境でも実行できます。`CHROME_PATH` で Chrome の場所を指定できます。`GPU_TEST_HEADED=1` を付けると実際の GPU でウィンドウを開いて実行します。検証内容は、SDF の頂点がゼロ面上にあること、法線が外向きで単位長であること、三角形の向き、閉じた形が水密であること、形が小さくなったフレームや空の結果で前フレームの三角形が残らないこと、高さ場の頂点と法線が CPU の計算と一致すること、インスタンスが ID ごとに GPU で更新されて CPU への読み戻しなしで描かれること、1 バッチが 1 つのレンダーパスで 1 回の描画命令になること（影のパスを含む）などです。

### README の画像を撮り直す

```sh
npm run examples &          # サンプルを起動
npm run capture             # spec/images/ に PNG と GIF を書き出す（sea / wall / spheres / blackhole / physics / forest / rain / mirror-lake / aurora-fjord を個別に指定可）
```

## 目次

1. [形状データと SDF](spec/field.md) — 基本形状、変換、合成、単位、符号
2. [高さ場の API](spec/height-field.md) — 波の設定、ハイトマップの部分編集、壁と海の座標
3. [DynamicMeshGenerator の API](spec/dynamic-mesh.md) — 初期化、高さ場と SDF の生成方法、シェーダーからの高さの参照、更新と解放
4. [SDF からのメッシュ生成](spec/sdf-mesh.md) — 3D 格子、三角形化、GPU バッファー、間接描画
5. [衝突判定](spec/collision.md) — `DynamicMeshCollider` と `Collidable`、座標系・時刻・法線の向き、物理サンプル
6. [GPU インスタンシング](spec/instancing.md) — `DynamicInstances` のインスタンスデータ、更新の順序、バッチと描画命令の数、GPU での選別、解放、性能の記録項目、GPU での衝突検出の検討
7. [用途別の対応範囲](spec/use-cases.md) — 水面、草原、液体、煙や雲、メッシュ破壊
8. [npm 配布要件](spec/distribution.md) — GitHub からのインストール、パッケージ構成、受け入れ確認
9. [実装規約とサンプル要件](spec/development.md) — 英語の TSDoc／JSDoc、`index.ts`、実行可能なサンプル

## 静止画

[![夕暮れの湖に映る雪山と鳥居](spec/images/mirror-lake.png)](examples/README.md#夕暮れの湖mirror-lake)

[![オーロラの下、雪山と赤い漁師小屋が湖面に映り、流れ星が横切る](spec/images/aurora-fjord.png)](examples/README.md#オーロラのフィヨルドaurora-fjord)

| 海 | 壁（編集前） | 壁（編集後） |
| --- | --- | --- |
| ![海](spec/images/sea.png) | ![編集前の壁](spec/images/wall-before.png) | ![編集後の壁](spec/images/wall-after.png) |

| 球（分離） | 球（融合） |
| --- | --- |
| ![分離した球](spec/images/spheres-apart.png) | ![融合した球](spec/images/spheres-merged.png) |

| ブラックホール | 斜め上から（`?elevation=35`） | 背景を経緯線にした確認用表示（`?sky=grid`） |
| --- | --- | --- |
| ![ブラックホール](spec/images/blackhole.png) | ![斜め上から見たブラックホール](spec/images/blackhole-above.png) | ![経緯線の背景で見た重力レンズ](spec/images/blackhole-grid.png) |

| 波打つ床を転がる球（`?t=6`） |
| --- |
| ![波打つ床を転がる球](spec/images/physics.png) |

| 森（`?t=6`、12,000 本、影あり） | 雨（`?t=7.25`、合体中の二滴を局所メッシュで描画） |
| --- | --- |
| ![森](spec/images/forest.png) | ![雨](spec/images/rain.png) |

| 草原（8K で書き出して縮小） |
| --- |
| ![青空と緑の丘の草原](spec/images/grassland.jpg) |

草原の画像は重いため `npm run capture` の対象外です。実際の GPU で `grassland.html?t=12` を開き、「Save 8K PNG」で書き出したものを縮小しています。
