# DynamicMeshGenerator の API

`DynamicMeshGenerator` は Three.js の `Mesh` を継承する、コンピュートシェーダーで更新可能な格子メッシュです。格子の接続を初期化時に作り、描画フレームごとに位置と法線を GPU 上で更新します。

## 型

`Vec2` は[形状データと SDF](field.md#型)、`SurfaceOrientation` と `HeightProfile` は[高さ場の API](height-field.md)で定義します。Three.js の型は `three/webgpu` から参照します。

```ts
import { BufferGeometry, Mesh, MeshStandardNodeMaterial, WebGPURenderer } from 'three/webgpu'

export interface GridSurface {
  readonly orientation: SurfaceOrientation
  readonly size: Vec2
  readonly segments: readonly [u: number, v: number]
}

export interface DynamicMeshGeneratorOptions {
  readonly renderer: WebGPURenderer
  readonly surface: GridSurface
  readonly profile: HeightProfile
  readonly color?: number
}

export declare class DynamicMeshGenerator extends Mesh<BufferGeometry, MeshStandardNodeMaterial> {
  constructor(options: DynamicMeshGeneratorOptions)
  setProfile(profile: HeightProfile): void
  tick(timeSeconds: number): void
  dispose(): void
}
```

## 初期化と更新

- 先に `await renderer.init()` を実行し、WebGPU バックエンドが使えるレンダラーを渡します。初期化前、WebGL バックエンド、解放済みオブジェクトへの更新は `Error` です。格子の寸法が正の有限値でない場合、分割数が正の整数でない場合、または対象デバイスの処理上限を超える場合は `RangeError` です。
- `size` は格子全体の幅と高さです。面内座標の原点を中心とします。`segments` はセル数で、頂点数は `(u + 1) * (v + 1)`、三角形数は `2 * u * v` です。表側は `xz` で `+Y`、`xy` で `+Z` を向きます。
- `color` は `0x000000` から `0xffffff` までの整数で、既定値は `0xffffff` です。通常の `Mesh` と同様にシーンへ追加でき、位置や回転も設定できます。ジオメトリとマテリアルの所有権はインスタンスにあります。
- `setProfile(profile)` は検証済みの値のスナップショットを保持します。次の `tick` で波のパラメーターとハイトマップを GPU に反映し、格子とそのインデックスを再利用します。マップの解像度が変わる場合はテクスチャを作り直します。格子の寸法や分割数を変える場合は新しいインスタンスを作成します。
- `tick(timeSeconds)` は時刻を設定し、メッシュにつき1回のコンピュートディスパッチをキューに積みます。戻り値は `void` です。有限の時刻を指定し、最初の描画より前に一度実行します。その後もアプリ側のフレームループから描画の直前に呼びます。
- `dispose()` はジオメトリ、マテリアル、関連する GPU リソースを解放します。複数回呼べます。シーンからの取り外しは呼び出し元が行います。レンダラーは呼び出し元が管理します。

## GPU バッファーと描画

格子のインデックスは初期化時に用意し、位置と法線用のストレージバッファーを確保します。コンピュートは1頂点を1スレッドで担当し、出力先の2つのバッファーに書き込みます。法線は同じ高さ関数の偏微分から求めます。`xz` では `normalize([-dh/du, 1, -dh/dv])`、`xy` では `normalize([-dh/du, -dh/dv, 1])` です。波と補間済みの高さを同じ入力から評価するため、隣のスレッドによる頂点の書き込みを待つ必要はありません。

TSL の `storage()` で読み書きするバッファーを定義し、`renderer.compute()` で更新します。描画側は `toAttribute()` を通して同じバッファーを頂点属性として参照し、位置と法線をノードマテリアルへ渡します。描画は GPU 上で完結します。描画範囲には、[高さの上限](height-field.md#高さと傾斜の上限)を使って、変形後の格子全体を含む境界を設定します。高さの定義を変えた場合は、頂点と境界を同じ `tick` で更新します。

「1ディスパッチ」は `tick` 1回に対する契約です。描画命令は後続の `renderer.render` が発行します。初期範囲は WebGPU での通常の描画です。GPU 上の実形状を使う CPU 側の `Raycaster`、物理判定、影用の描画パスは将来の対応です。

## 例

同じ波を、水平な海と垂直な壁に適用します。`renderer`、`scene`、`camera` はアプリが用意したオブジェクトです。

```ts
await renderer.init()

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
const wall = new DynamicMeshGenerator({
  renderer,
  surface: { orientation: 'xy', size: [12, 4], segments: [96, 32] },
  profile,
  color: 0x964b67,
})
wall.position.set(0, 2, -6)
scene.add(sea, wall)

renderer.setAnimationLoop((timeMs) => {
  const timeSeconds = timeMs / 1000
  sea.tick(timeSeconds)
  wall.tick(timeSeconds)
  renderer.render(scene, camera)
})
```

この例では、メッシュが2つあるのでコンピュートはフレームあたり2ディスパッチです。
