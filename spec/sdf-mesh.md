# SDF からポリゴンメッシュを生成する

`DynamicMeshGenerator.fromSdf()` は、[形状データ](field.md)で定義した場のゼロ面を、WebGPU で三角形に変換します。表面が融合・分離するときは、三角形のつながりと枚数が変わります。生成した頂点位置と法線を GPU に保持し、同じフレームの Three.js の描画で使います。

## 公開 API

`WebGPURenderer` は `three/webgpu`、`SdfNode` と `Bounds3` は[形状データ](field.md)の型です。

```ts
export interface SdfMeshOptions {
  readonly renderer: WebGPURenderer
  readonly field: SdfNode
  readonly bounds: Bounds3
  readonly cells: readonly [x: number, y: number, z: number]
  readonly color?: number
}
```

`DynamicMeshGenerator.fromSdf(options: SdfMeshOptions): DynamicMeshGenerator` で作成します。作成前に `await renderer.init()` を呼び、WebGPU バックエンドを利用できる状態にします。生成したオブジェクトをシーンに追加し、毎フレーム `tick(timeSeconds)` を呼んでから同じレンダラーで描画します。[クラス全体の API](dynamic-mesh.md)

| 引数 | 契約 |
| --- | --- |
| `renderer` | 生成と描画で共有する初期化済みの WebGPU レンダラー。 |
| `field` | メッシュのローカル座標と時刻で評価する形状。負の値が内側、ゼロが表面、正の値が外側。 |
| `bounds` | ローカル座標の軸平行境界箱。すべての成分は有限で、各軸で `min < max`。GPU 上でも範囲と格子間隔が有限かつ正で、隣接する格子点を区別できること。 |
| `cells` | X、Y、Z 軸それぞれのセル数。各成分は正の整数。サンプリング点は各軸に `cells[axis] + 1` 個あり、両端を含む。 |
| `color` | `0x000000` から `0xffffff` までの整数で指定するメッシュの色。既定値は `0xffffff`。 |

形状の差し替えには `setField(field)` を使います。ノード構造が同じなら、移動量や半径などの数値を次の `tick()` に渡します。ノードの種類やつながりが変わったときはコンピュート処理を組み直します。`bounds` と `cells` は作成時に決まり、変更時は新しいインスタンスを作ります。

境界箱の外ではポリゴンを生成しません。ゼロ面が範囲の外へ続くと、その位置でメッシュが途切れます。閉じた形として描く場合は、アニメーション中の形状も含めて境界箱の内側に収めます。Three.js の視錐台カリングには、生成可能な頂点をすべて含むこの境界箱を使います。

## 三角形の生成

1. 各セルを 1 GPU スレッドに割り当て、隣のセルと共有する格子点では同じ座標から場を評価します。8 頂点に非有限値が一つでもあれば、そのセルを飛ばします。
2. Marching Tetrahedra を使い、セルの最小角と最大角を結ぶ対角線のまわりに、立方体を 6 個の四面体へ分割します。各四面体の頂点は `000`、`e_i`、`e_i + e_j`、`111` です。`e_i` と `e_j` は異なる座標軸の単位ベクトルで、軸の順序を区別した 6 通りを使います。隣接セルの共有面は同じ対角線で分割されます。
3. 各四面体で、評価値が負の頂点を内側、ゼロ以上の頂点を外側とします。内外をまたぐ辺を線形補間し、ゼロ面との交点を求めます。辺の端点は格子座標で同じ順に並べてから補間し、共有辺で計算を揃えます。
4. 符号の組み合わせから四面体ごとに 0〜2 枚の三角形を作り、頂点順を負側から正側へ向くように揃えます。ゼロ面が格子点を通って頂点が重複する場合など、面積がゼロまたは頂点位置が非有限になった三角形を除きます。
5. 頂点の法線には、場の勾配を有限差分で近似して正規化した値を使います。差分幅は最小セル間隔の半分とし、勾配がゼロまたは非有限なら外向きの面法線を使います。すべての計算をセル内の入力データと場の評価から行うため、他の GPU スレッドが書き込む頂点を参照せずに済みます。

格子より細い突起や穴は、格子点で正負が切り替わらず捉えられない場合があります。境界箱を絞るか、必要な軸のセル数を増やして解像度を調整します。

## GPU バッファーと間接描画

初期実装は非インデックスの三角形を連続した領域に詰めます。各セルの上限は 12 三角形、つまり 36 頂点です。作成時に `cells[0] * cells[1] * cells[2] * 36` 頂点分の位置と法線を確保します。容量の計算では整数の桁あふれを検出し、頂点数が `u32` に収まることと、実際の GPU のバッファーサイズ、ストレージバインディングサイズ、バインディング数、コンピュートのディスパッチ上限に収まることを確保前に確認します。上限を超える解像度には `RangeError` を送出します。セル数を減らして作り直せます。

フレームごとの処理は以下の順です。

1. CPU から、非インデックス間接描画の引数バッファーに `[0, 1, 0, 0]`（`vertexCount, instanceCount, firstVertex, firstInstance` の 4 個の `u32`）をアップロードします。Three.js の `IndirectStorageBufferAttribute.needsUpdate` を設定して、コンピュート前に反映させます。
2. 1 回のコンピュートディスパッチで全セルを処理します。三角形があるセルは、除外処理を終えた有効頂点数を `atomicAdd` で `vertexCount` に加え、戻り値の開始位置から自分の頂点と法線を書き込みます。セル間の処理順は描画に影響しません。
3. Three.js の `BufferGeometry.setIndirect()` に同じ引数バッファーを設定し、描画に使います。描画時は GPU が生成した頂点数だけを読み、頂点数がゼロなら三角形を描きません。頂点と頂点数を CPU に読み戻す処理はありません。

リセット用のアップロード、コンピュートのディスパッチ、間接ドローはそれぞれ独立した GPU 操作です。カウンターのリセットをコンピュートシェーダー内で行うと、別のワークグループの加算と競合するため、ディスパッチの前にアップロードします。

実装時には Three.js の対象バージョンを固定し、同じバッファーへのアップロード、GPU によるカウンターの更新、間接描画がこの順で行われることを確認します。特に、描画時に初期値が再アップロードされないこと、形が小さくなったフレームに前フレームの余分な三角形が残らないこと、空の結果が描画されないことを検証します。

## 使用例

二つの球が近づくと接合部がなめらかにつながり、離れると別々のメッシュ表面になります。`renderer`、`camera` と、照明を含む `scene` はアプリが用意します。

```ts
function mergedSpheres(halfSeparation: number): SdfNode {
  return {
    kind: 'smoothUnion',
    radius: 0.24,
    a: {
      kind: 'transform',
      translation: [-halfSeparation, 0, 0],
      child: { kind: 'sphere', radius: 0.65 },
    },
    b: {
      kind: 'transform',
      translation: [halfSeparation, 0, 0],
      child: { kind: 'sphere', radius: 0.65 },
    },
  }
}

await renderer.init()

const mesh = DynamicMeshGenerator.fromSdf({
  renderer,
  field: mergedSpheres(0.6),
  bounds: { min: [-2, -1.25, -1.25], max: [2, 1.25, 1.25] },
  cells: [32, 20, 20],
  color: 0x91dc78,
})

scene.add(mesh)
renderer.setAnimationLoop((timeMs) => {
  const timeSeconds = timeMs / 1000
  mesh.setField(mergedSpheres(0.6 + 0.25 * Math.sin(timeSeconds)))
  mesh.tick(timeSeconds)
  renderer.render(scene, camera)
})
```
