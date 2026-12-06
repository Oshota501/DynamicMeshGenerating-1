# SDF のレイマーチング

`RaymarchedSdf` は [形状の定義](field.md) で記述した表面を、Three.js のシーンに表示する `Mesh` です。フラグメントシェーダーがピクセルごとに形状を評価します。球の融合や、時間で波打つ面などを、頂点バッファーへの変換を挟まずに描けます。

## 公開 API

`Mesh` は `three/webgpu`、`SdfNode` と `Bounds3` は[形状の定義](field.md#型)の型です。

```ts
import { Mesh } from 'three/webgpu'

export interface RaymarchedSdfOptions {
  readonly field: SdfNode
  readonly bounds: Bounds3
  readonly color?: number
  readonly maxSteps?: number
  readonly epsilon?: number
}

export declare class RaymarchedSdf extends Mesh {
  constructor(options: RaymarchedSdfOptions)
  setField(field: SdfNode): void
  setTime(timeSeconds: number): void
  dispose(): void
}
```

| 引数 | 契約 |
| --- | --- |
| `field` | メッシュのローカル座標で評価する形状。 |
| `bounds` | 探索を行うローカル座標の軸平行境界箱。すべての成分は有限で、各軸で `min < max`。形状を最後まで描くには、アニメーション中の形状も含めて箱に収める。無限平面などは箱の内側だけ表示する。箱に沿う断面は生成しない。 |
| `color` | `0x000000` から `0xffffff` までの整数で指定する表面色。既定値は `0xffffff`。初期仕様では照明に依存しない。 |
| `maxSteps` | ピクセルごとの最大反復回数。正の整数。既定値は `128`。上限に達した場合はそのピクセルを破棄する。 |
| `epsilon` | ヒット判定に使うローカル座標単位の正の有限値。既定値は `0.001`。 |

コンストラクターと `setField()` は、検証した形状のスナップショットを保持します。不正な形状や数値には `RangeError` を送出します。`setField()` は、更新後の形状に合わせて距離の補正値を更新します。ノードの種類やつながりが変わったときはシェーダーを組み直し、構造が同じなら数値パラメーターを更新できます。探索範囲を変える場合は新しいインスタンスを作ります。

`setTime()` は描画で使う秒単位の有限値を設定します。初期値は `0` です。アニメーションの巻き戻しにも同じメソッドを使えます。時刻の設定は GPU パラメーターの更新で、コンピュートのディスパッチを伴いません。

`dispose()` はインスタンスが所有するジオメトリ、マテリアルなどを解放します。呼び出し前にシーンから取り外します。複数回の解放は可能です。解放後の `setField()` と `setTime()` は `Error` を送出します。

## 描画と深度

1. 画面全体を覆う三角形を描き、ピクセルごとにカメラの射線を求めます。カメラが境界箱の内側にいても同じ仕組みで描画できます。三角形には Three.js の通常の視錐台カリングを適用しません。
2. ピクセルの近クリップ面と遠クリップ面の位置を、ビューと射影の逆変換で求め、メッシュのローカル座標へ変換します。この線分を境界箱で切り詰めます。箱と交差しないピクセルは破棄します。
3. 切り詰めた区間で形状を評価し、ヒット点を求めます。ヒットしないピクセルは色も深度も書き込みません。
4. ヒット点を描画時のカメラで射影し、ノードマテリアルの `depthNode` から深度を書き込みます。これにより、Three.js の不透明メッシュと同じ深度バッファーで手前と奥を判定できます。

初期の対象は `WebGPURenderer` の WebGPU バックエンドで、標準の深度設定を使う `PerspectiveCamera` と `OrthographicCamera` です。画面全体を覆う三角形は射線を発生させるためのジオメトリなので、Three.js 標準のレイキャストによる表面の選択、影、半透明、煙や雲のような体積描画は別の対応範囲とします。実装時には使用する Three.js のバージョンを固定し、TSL から設定したヒット深度と通常のメッシュの深度が一致することを検証します。

## 歩幅とヒット判定

形状関数 `f(p,t)` は表面でゼロ、内側で負、外側で正です。形状ツリー全体に適用できるリプシッツ定数の上限 `L > 0` を使うと、`abs(f(p,t)) / L` は表面までの距離の下限になります。たとえば高さ場の値 `w - h(u,v,t)` には、面上での高さの最大傾斜を上から抑える値 `Lh` を用いて `L = sqrt(1 + Lh²)` を使います。[形状の定義](field.md)

```text
t = 境界箱に入る位置
最大 maxSteps 回繰り返す
  t が探索区間の終端を超えたら破棄する
  p = rayOrigin + rayDirection * t
  step = abs(f(p, timeSeconds)) / L
  step が epsilon 以下なら p をヒット点にする
  次の t = t + step
  丸め誤差で t が進まなければ破棄する
ヒットしなければ破棄する
```

`rayDirection` はローカル座標で正規化します。開始点が形状の内側にある場合も、絶対値を使って射線の進行方向に最初の表面を探します。距離の下限を使うので `epsilon` は描画上の近似判定です。上限 `L` を大きく見積もると歩幅が小さくなり、反復回数が増えたり、実際の表面に達する前にヒットと判定したりします。指定した上限回数の範囲で見た目を確認しながら調整します。

## 使用例

```ts
const sphere = new RaymarchedSdf({
  field: { kind: 'sphere', radius: 1 },
  bounds: { min: [-1.2, -1.2, -1.2], max: [1.2, 1.2, 1.2] },
  color: 0x91dc78,
})

scene.add(sphere)
await renderer.init()

renderer.setAnimationLoop((timeMs) => {
  sphere.setTime(timeMs / 1000)
  renderer.render(scene, camera)
})
```

`scene` と `camera` はアプリ側で作成し、`renderer` は WebGPU バックエンドで初期化した `WebGPURenderer` です。実装の確認では、球より手前と奥に通常のメッシュを置いた場合の隠れ方、カメラが境界箱内に入った場合、境界箱に接しない射線を確認します。
