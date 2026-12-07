# GPU インスタンシング（DynamicInstances）

`DynamicInstances` は、同じ形をした多数の物体（木、草、雨粒、破片など）を、GPU 上で更新してまとめて描画するためのモジュールです。単独でも使えますし、`DynamicMeshGenerator` の地形や SDF メッシュと組み合わせることもできます。

- インスタンスごとに ID、初期の位置・向き・拡大率、処理ごとの値（揺れの位相、終端速度など）を持ちます。
- 毎フレームの更新処理は TypeScript で書いた TSL 関数で、GPU 上でインスタンスごとに並列に実行されます。インスタンスごとの違いは ID と各インスタンスの値から作ります。
- 更新した位置や速度は GPU のメモリーに残り、次のフレームの更新と描画にそのまま使われます。座標を CPU に読み戻す処理はありません。
- `createBatch()` で作るバッチ（`DynamicInstanceBatch`、`Mesh` の派生クラス）は、ジオメトリとマテリアルを共有するインスタンスを、1 つのレンダーパスにつき 1 回の描画命令で描きます。種類、LOD、マテリアルが違うものは別のバッチにします。
- 根元を固定した木の揺れのように、時刻と位相から決まる変形は、バッチの頂点シェーダー（`vertex`）で計算します。

TypeScript の任意のコードを WGSL に変換する機能ではありません。更新処理と頂点処理は TSL（`three/tsl` のノード）で書きます。WebGPU バックエンドでのみ動作します。

## 使い方

```ts
import { ConeGeometry, MeshStandardNodeMaterial } from 'three/webgpu'
import { sin, vec3 } from 'three/tsl'
import { DynamicInstances } from 'dynamic-mesh-generating'

const trees = new DynamicInstances({
  renderer,                 // await renderer.init() 済みの WebGPURenderer
  count: 1000,
  positions,                // count * 3 個の数値
  scales,                   // count 個（一様）または count * 3 個（軸ごと）
  attributes: { phase: { type: 'float', values: phases } },  // 定数（シェーダーからは読み取り専用）
  state: { bend: { type: 'vec2' }, bendVelocity: { type: 'vec2' } },  // 更新処理が書き換え、次のフレームに残る値
  update: ({ state, attributes, time, delta }) => {
    // GPU 上でインスタンスごとに実行される TSL
    const target = vec3(sin(time.add(attributes.phase)).mul(0.2), 0, 0).xz
    state.bendVelocity.addAssign(target.sub(state.bend).mul(20).mul(delta))
    state.bend.addAssign(state.bendVelocity.mul(delta))
  },
})

const near = trees.createBatch({
  geometry: new ConeGeometry(1, 4),
  material: new MeshStandardNodeMaterial({ color: 0x2f6b3a }),
  select: ({ distance }) => distance.lessThan(60),          // 省略するとすべてのインスタンスを描く
  vertex: ({ geometryPosition, objectPosition, state }) => {
    const h = geometryPosition.y.add(2).div(4)               // 根元 0、先端 1
    return { position: objectPosition.add(vec3(state.bend.x, 0, state.bend.y).mul(h.mul(h))) }
  },
})
scene.add(near)

renderer.setAnimationLoop((ms) => {
  trees.tick(ms / 1000, camera)   // update + select を 1 回の送信で
  renderer.render(scene, camera)
})
```

`examples/src/forest/trees.ts`（森）と `examples/src/rain/drops.ts`（雨）が実際の使用例です。

## インスタンスのデータ

| 種類 | 内容 | 更新処理から | 頂点処理・選別から | CPU から |
| --- | --- | --- | --- | --- |
| ID | `ids`（省略時はインデックス）。`uint` | 読む | 読む | 作成時のみ |
| 姿勢 | `position`（vec3）、`orientation`（単位四元数 `[x, y, z, w]`）、`scale`（vec3） | 読み書き | 読む | `setInstance()` |
| 定数 `attributes` | `float` / `vec2` / `vec3` / `vec4` の名前付きフィールド | 読む | 読む | `setInstance()` |
| 状態 `state` | 同上。更新処理が書き換え、次のフレームに引き継ぐ | 読み書き | 読む | `setInstance()` |

- 省略した初期値は、位置 0、向きは回転なし、拡大率 1、属性と状態は 0 です。`values` は `count ×` 成分数の数値です。
- すべてのフィールドは 1 つのストレージバッファーに入ります。1 フィールドを `vec4` 1 個分（16 バイト）とし、フィールドごとに全インスタンス分を並べます（インスタンス `i` のフィールド番号 `s` は要素 `s * count + i`）。フィールド番号は 0 が位置、1 が向き、2 が拡大率、その後に状態、属性の順です。必要なメモリーは `(3 + 状態数 + 属性数) × count × 16` バイトで、`maxStorageBufferBindingSize` を超えると `RangeError` になります。
- 不正な値（個数違い、有限でない数、長さ 0 の四元数、`count` が 1〜2³²−1 の整数でない、など）はすべて `RangeError` です。

### CPU からの書き込み

- `setInstance(index, values)` は、渡したフィールドだけを書き換えて、すぐに GPU へ送ります（`GPUQueue.writeBuffer`）。ほかのインスタンスや、渡さなかったフィールドの GPU 上の値はそのままです。雨のサンプルでは、台本どおりに動く 4 滴の位置・半径・表示フラグを毎フレームこれで書いています。
- `reset()` は全インスタンスを作成時の値に戻し、時刻の記録も消します。固定時刻の表示やスクリーンショットでは、`reset()` の後に一定の刻みで `update()` を繰り返して状態を再現します（森と雨の `showAt()`）。

## 更新処理（`update`）

`update` には `InstanceUpdateContext` が渡されます。

- `index`、`id`、`position`、`orientation`、`scale`、`attributes`、`state`、`time`（秒）、`delta`（前回の `update` からの秒数。初回は 0）、`count`。
- `position`・`orientation`・`scale`・`state` の各フィールドは、処理の前に GPU メモリーから読み込んだローカル変数です。`.assign()` や `.addAssign()` で書き換えると、処理の後に書き戻されます。`attributes` は読み取り専用です。
- `read(index)` で別のインスタンスを読めます（近傍との相互作用用）。同じ更新処理の中ではほかのインスタンスも並列に動いているため、読めるのはその更新の前か後のどちらかの値です。
- TSL の `Return()` は使わないでください（書き戻しが実行されなくなります）。分岐は `If()` で書きます。

## 更新の順序

1 フレームの中で、次の順に呼びます。

1. `setInstance()`（任意、いつでも）: CPU からの個別の書き込み。すぐに送信されます。
2. `update(time)`: `time` と `delta` を設定し、全インスタンスの更新処理を実行します。
3. `select(camera)`: `select` を持つバッチごとに、描くインスタンスを GPU で選びます。選別は 2 で書いた位置を見ます。
4. `renderer.render(scene, camera)`: 各バッチが 2 の姿勢と状態、3 の選別結果で描画します。

`tick(time, camera)` は 2 と 3 を 1 回のコンピュート送信で行います。`select` を持たないバッチは毎フレーム全インスタンスを描くので、3 は不要です。

## バッチと描画

`createBatch({ geometry, material, select?, vertex? })` が返す `DynamicInstanceBatch` をシーンに追加します。

- **描画命令の数:** `select` なしのバッチはインスタンス数を指定した通常のインスタンス描画、`select` ありのバッチは GPU が書いた個数を使う間接描画（`drawIndirect` / `drawIndexedIndirect`）です。どちらもレンダーパスごとに 1 回です。影を落とすバッチは、シャドウマップのパスでもう 1 回描かれます。
- **ジオメトリ:** 属性とインデックスを共有します（コピーしません）。同じジオメトリを複数のバッチや普通のメッシュで使えます。グループとモーフターゲットには対応しません。
- **マテリアル:** バッチがマテリアルの `positionNode` を設定するため、1 つのマテリアルは同時に 1 つのバッチにしか使えません（2 つ目は `RangeError`）。同じ見た目のバッチを複数作るときは `material.clone()` を渡します。`colorNode` などほかのノードは自由に設定できます。
- **頂点処理（`vertex`）:** `InstanceVertexContext` の `geometryPosition`（姿勢を適用する前の頂点）、`objectPosition`（姿勢を適用した頂点）、`toObject()`、`toObjectNormal()` などを使い、新しい `position` と `normal` を返します。影のパスでも同じ処理が動くので、影も一緒に揺れます。座標は「バッチのローカル座標」です。バッチを原点から動かさなければワールド座標と同じです。
- **選別（`select`）:** `InstanceSelectContext` の `cameraPosition`、`distance`（カメラからの距離）、`inView(radius, center?)`（視錐台と球の判定）と、インスタンスの値から `bool` のノードを返します。GPU が条件を満たすインスタンスを `atomicAdd` で一覧に追加し、その個数を間接描画の引数に書きます。LOD（距離で詳細と簡易のモデルを分ける）、画面外の除外、種類ごとの分割に使います。
- `readInstanceCount()` は、直近の選別で選ばれた個数を CPU に読み戻します。表示やデバッグ用で、描画には不要です。
- バッチの `frustumCulled` は `false` です（インスタンスはメッシュの外接球の外にも置けるため）。画面外を除くには `select` で `inView()` を使います。`raycast()` は何もしません。

## 解放

- `batch.dispose()`: バッチをインスタンスから外し、選別用のバッファーを解放し、マテリアルの `positionNode` を元に戻します。シーンからの削除は呼び出し側で行います。
- `instances.dispose()`: 作ったすべてのバッチを `dispose()` し、インスタンスのバッファーと更新シェーダーを解放します。何度呼んでも安全です。解放後の操作は `Error` です。
- バッチに渡したジオメトリとマテリアルは呼び出し側のものです。どちらの `dispose()` も解放しません。

## 描画命令の数を確かめる

Three.js の `renderer.info.render.drawCalls` は間接描画を数えません（r187）。サンプルとテストでは、`GPURenderPassEncoder` の `draw` / `drawIndexed` / `drawIndirect` / `drawIndexedIndirect` を包んで、レンダーパスごとに数えています（`examples/src/draw-calls.ts`）。

- Three.js はシャドウマップを、メインのレンダーパスを開いたまま別のパスで描きます。そのため「最後に開いたパス」に数えると影の描画がメインに混ざります。上の実装はエンコーダーごとに数え、入れ子のパスを影のパスとして表示します。
- 森のサンプルの表示例: `main 6 draws (4 instanced batches) · shadow 4 draws (4 instanced batches)`。メインパスの 6 回は、4 つのバッチ（樹種 2 × LOD 2）、地形、背景です。影のパスは 4 つのバッチだけです。
- 雨のサンプルの表示例: `main 3 draws (2 instanced batches)`（球と筋のバッチ、背景）。二滴の合体中は `main 4 draws (2 instanced batches + 1 local SDF mesh)` になります。
- `npm run test:gpu` の `test/gpu/instancing.ts` は、ジオメトリとマテリアルが 1 組のバッチが 1 つのレンダーパスで 1 回の描画命令になること、影のパスでも 1 回であること、異なる ID のインスタンスが GPU 上で更新され、CPU に座標を読み戻さずに描かれること（画素を読んで位置を確認）などを検証します。

## 性能を比較するときの記録項目

森のページ（`examples/forest.html`）の右上に、比較に必要な値を表示しています。URL で条件を変えられます: `?trees=12000`（本数）、`?lod=60`（詳細モデルを使う距離 m）、`?shadows=0|1`、`?shadowmap=1024|2048|4096`、`?wind=1`。

計測結果は次の項目をそろえて記録してください。

| 環境（GPU / OS / ブラウザー） | 解像度 | 木の本数（描画された本数） | LOD 距離 | 影（解像度） | 描画命令（main / shadow） | ms/frame |
| --- | --- | --- | --- | --- | --- | --- |
| SwiftShader（CPU によるソフトウェア WebGPU）/ Linux / Chrome for Testing 158 ヘッドレス | 960×540 | 12,000（描画: 詳細 529、簡易 5,279） | 60 m | あり（2048²） | 6 / 4 | 約 1,300（実 GPU の目安にはなりません） |
| （実 GPU の結果を追記） | | | | | | |

- ms/frame はページの表示値（0.5 秒ごとの平均）です。ブラウザーのフレームレート上限（多くは 60 fps）に張り付いているときは、本数や解像度を上げて上限から離してから比べます。
- 描画される本数は LOD とカメラで変わるため、表示の `drawn` の値も一緒に記録します。

## 雨のサンプルの構成

`examples/rain.html` は、インスタンシングと局所的なメッシュ生成を組み合わせた例です。

- 落下速度の異なる 2 万粒の雨（`?drops=` で変更）を `DynamicInstances` の更新処理で並列に動かします。重力は 0.5 単位/秒² と弱く、各粒は自分の終端速度（背景の粒で 0.3〜0.6 単位/秒程度、大きい粒ほど速い）に近づきながら、風で少し横に流れます。下端を出た粒は、ID と再出発回数から作った乱数の位置で上端に戻ります。
- カメラから 7 単位（`?near=`）より近い粒は球、遠い粒は速度方向に伸びた細い筋（カメラを向く板）で描きます。どちらも 1 回の描画命令です。
- 手前の二組は台本どおりに動き、速い粒が遅い粒に追いつきます。表面の間隔が 0.05 になった時点で二滴のインスタンスを非表示にし（`state.hidden` を選別で除外）、二滴の周りだけの小さな `fromSdf()` メッシュ（30×44×29 セル）が `smoothUnion` でつないだ形を描きます。二つの球は質量中心に寄りながら、合計体積の半径へ近づくので、首がふくらんで一滴に丸まります。丸まった後は、速いほうのインスタンスが合体後の半径で表示を引き継ぎ、運動量を保ったまま落下して画面外へ出ます。合体中に元の二滴が重ねて描かれることはありません。
- 台本は時刻の式で決まるため、CPU は衝突の位置と時刻を GPU から読み戻さずに知っています。二組の合体は時間がずれているので、局所メッシュは 1 つで足ります。

## 次の段階: GPU での衝突検出

台本を使わずに、大量の粒の中から追いつく組を GPU で見つけ、CPU に読み戻さずに局所メッシュへ渡す構成の検討です。

1. **空間の分割（ビニング）:** 粒を一様な格子のセルに振り分けます。セルの大きさは「最大半径 × 2 + 1 フレームの最大移動量」以上にします。コンピュートで (a) セルごとの個数を `atomicAdd` で数え、(b) 前置和で各セルの開始位置を求め、(c) 粒の番号をセル順に並べた一覧を作ります。セル数が大きい場合は、セル番号のハッシュで固定長の表に入れます。
2. **軌跡での判定:** 各粒は自分と隣接 27 セルの粒だけを調べます。フレーム開始時の位置と速度から、二つの球の距離が半径の和になる時刻を 2 次方程式で求め、`0 ≤ t ≤ delta` なら衝突とします。位置だけで判定すると、速い粒がすり抜けることがあるためです。雨では、上にある粒が下の粒より速い組だけが候補になります。
3. **組の確定:** 一つの粒が複数の組に入らないように、ID の小さいほうが組を持つ、`atomicMin` で相手を予約する、などで一意にします。確定した組は `atomicAdd` で衝突一覧に追加し、二滴の `state.hidden` を GPU 上で 1 にします（現在の `update` 内で `read(index)` を使えば相手の値も読めます）。
4. **局所メッシュへの受け渡し:** 局所メッシュをスロットの集まり（たとえば最大 16 組）として用意し、衝突一覧からスロットを割り当てて、二つの中心・半径・ブレンド半径を GPU のバッファーに書きます。三角形化のコンピュートは、スロットごとに局所格子を評価し、空きスロットでは何も出力しません。頂点数は間接描画の引数に書かれるので、CPU は組の数も位置も知る必要がありません。発生した組の数で三角形化のディスパッチ数を変えたい場合は、Three.js の `renderer.compute(node, IndirectStorageBufferAttribute)`（間接ディスパッチ）を使えます。
5. **合体の完了:** 経過時間が合体時間に達したスロットは、片方のインスタンスに合体後の半径と運動量から求めた速度を書き、もう片方を非表示のまま再利用待ちにして、スロットを空けます。

現在の `fromSdf()` は形状の数値を CPU から uniform で受け取ります（`setField()`）。4 を実現するには、形状の数値をストレージバッファーから読む SDF メッシュ（またはスロット付きの局所メッシュ）を新しく用意する必要があります。1〜3 は今の `DynamicInstances` の更新処理と別のコンピュートシェーダーで組めます。
