# DynamicMeshGenerator の API

`DynamicMeshGenerator` は Three.js の `Mesh` を継承します。コンストラクターは高さ場を変形する固定格子メッシュを作ります。`fromSdf()` は、球の融合や穴あけのように表面のつながりが変わる形を、毎フレーム三角形化するメッシュを作ります。どちらも描画フレームごとに `tick()` で更新します。

## 型

`Vec2` と `SdfNode` は[形状データと SDF](field.md#型)、`SurfaceOrientation` と `HeightProfile` は[高さ場の API](height-field.md)、`SdfMeshOptions` は[SDF からのメッシュ生成](sdf-mesh.md)で定義します。

```ts
import { BufferGeometry, Mesh, MeshStandardNodeMaterial, Node, WebGPURenderer } from 'three/webgpu'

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

export type FloatNodeInput = Node<'float'> | number

export interface HeightFieldSample {
  readonly height: Node<'float'>
  readonly gradient: Node<'vec2'>
  readonly normal: Node<'vec3'>
}

export declare class DynamicMeshGenerator extends Mesh<BufferGeometry, MeshStandardNodeMaterial> {
  constructor(options: DynamicMeshGeneratorOptions)
  static fromSdf(options: SdfMeshOptions): DynamicMeshGenerator
  setProfile(profile: HeightProfile): void
  setField(field: SdfNode): void
  tick(timeSeconds: number): void
  sampleHeight(u: FloatNodeInput, v: FloatNodeInput): HeightFieldSample
  readonly heightFieldVersion: number
  readonly gridSurface: GridSurface | null      // 高さ場メッシュの格子。SDF メッシュでは null
  readonly heightProfile: HeightProfile | null  // 最後に渡したプロファイル（tick 前のものを含む）。SDF メッシュでは null
  dispose(): void
}
```

## 初期化と更新

- 先に `await renderer.init()` を実行し、WebGPU バックエンドが使えるレンダラーを渡します。初期化前、WebGL バックエンド、解放済みオブジェクトへの更新は `Error` です。格子の寸法が正の有限値でない場合、分割数が正の整数でない場合、または対象デバイスの処理上限を超える場合は `RangeError` です。
- 高さ場の `size` は格子全体の幅と高さで、面内座標の原点を中心とします。`segments` はセル数で、頂点数は `(u + 1) * (v + 1)`、三角形数は `2 * u * v` です。表側は `xz` で `+Y`、`xy` で `+Z` を向きます。
- `color` は `0x000000` から `0xffffff` までの整数で、既定値は `0xffffff` です。通常の `Mesh` と同様にシーンへ追加でき、位置や回転も設定できます。ジオメトリとマテリアルの所有権はインスタンスにあります。
- `setProfile(profile)` は、高さ場メッシュの波とハイトマップを次の `tick` で反映するように設定します。格子とインデックスは再利用し、マップの解像度が変わる場合はテクスチャを作り直します。`setField(field)` は、`fromSdf()` で作ったメッシュの形状を次の `tick` で反映するように設定します。どちらも検証済みの値のスナップショットを保持し、作成方法に対応しない更新メソッドには `Error` を送出します。格子の寸法や分割数を変える場合は新しいインスタンスを作成します。
- `tick(timeSeconds)` は時刻を設定し、メッシュにつき1回のコンピュートディスパッチをキューに積みます。戻り値は `void` です。有限の時刻を指定し、最初の描画より前に一度実行します。その後もアプリ側のフレームループから描画の直前に呼びます。
- `dispose()` はジオメトリ、マテリアル、関連する GPU リソースを解放します。複数回呼べます。シーンからの取り外しは呼び出し元が行います。レンダラーは呼び出し元が管理します。

## シェーダーから高さを読む

`sampleHeight(u, v)` は、高さ場メッシュの高さ関数を TSL のシェーダー内で評価するノードを返します。草や岩を地形の上に置く、海を波の高さで塗り分ける、といった処理を、CPU への読み戻しなしで行えます。返り値の `height` は高さ（`Node<'float'>`）、`gradient` は偏微分 `(dh/du, dh/dv)`（`Node<'vec2'>`）、`normal` はメッシュのローカル座標での単位法線（`Node<'vec3'>`）で、頂点に書き込まれる法線と同じ式です。ノードマテリアルの各ノード（`positionNode`、`colorNode`、`fragmentNode` など）とコンピュートシェーダーのどちらでも使えます。

- **座標:** `u` と `v` はメッシュのローカル座標での面内座標です。`xz` では `(u, v) = (x, z)` で高さはローカルの `+Y` 方向、`xy` では `(u, v) = (x, y)` で高さはローカルの `+Z` 方向です（[座標とサンプリング](height-field.md#座標とサンプリング)）。格子の範囲外でも値を返します。波はそのまま続き、ハイトマップは端のサンプルにクランプされます。メッシュを移動・回転・拡大している場合は、ワールド座標をメッシュのローカル座標に直してから渡します。引数には TSL の float ノードか有限の数値を渡します。有限でない数値は `RangeError` です。
- **時刻と編集:** ノードは直前の `tick()` の時刻で評価します。`setProfile()` で渡した波やハイトマップの編集も、次の `tick()` で頂点と同時に反映されます。頂点を動かすコンピュートシェーダーと同じ uniform とストレージバッファーを読むため、同じ入力と時刻では格子の頂点位置と一致します（`npm run test:gpu` で波とハイトマップ編集の両方を検証しています）。描画の前に `tick()` を呼ぶ順序は、メッシュ自身と同じです。
- **寿命:** 作ったノードは、`dispose()` するまで、または波の数やハイトマップの解像度が変わる `setProfile()` が `tick()` で反映されるまで有効です。構造が変わると GPU のコードを作り直し、`heightFieldVersion` が 1 増えます。それ以前のノードは変更前の値を読み続けるため、`sampleHeight()` を呼び直して、そのノードを使うマテリアルに `material.needsUpdate = true` を設定します。振幅や位相、ハイトマップのサンプル（`patchHeightMap()` の編集を含む）を変えるだけなら作り直しは不要です。`fromSdf()` で作ったメッシュで呼ぶと `Error` で、`heightFieldVersion` は常に `0` です。

```ts
import { mix, positionLocal, smoothstep, vec3 } from 'three/tsl'

// 海（orientation: 'xz'）を波の高さで塗り分ける。波頭ほど白くなる。
const { height } = sea.sampleHeight(positionLocal.x, positionLocal.z)
sea.material.colorNode = mix(vec3(0.05, 0.3, 0.45), vec3(0.9), smoothstep(0.2, 0.35, height))
```

サンプルでは、草原（`examples/src/grassland/grass.ts`）が草の根元の高さを、ブラックホール（`examples/src/blackhole/disk.ts`）が降着円盤の密度を `sampleHeight()` で読んでいます。

## 高さ場の GPU バッファーと描画

格子のインデックスは初期化時に用意し、位置と法線用のストレージバッファーを確保します。コンピュートは1頂点を1スレッドで担当し、出力先の2つのバッファーに書き込みます。法線は同じ高さ関数の偏微分から求めます。`xz` では `normalize([-dh/du, 1, -dh/dv])`、`xy` では `normalize([-dh/du, -dh/dv, 1])` です。波と補間済みの高さを同じ入力から評価するため、隣のスレッドによる頂点の書き込みを待つ必要はありません。

TSL の `storage()` で読み書きするバッファーを定義し、`renderer.compute()` で更新します。描画側は `toAttribute()` を通して同じバッファーを頂点属性として参照し、位置と法線をノードマテリアルへ渡します。描画範囲には、[高さの上限](height-field.md#高さの上限)を使って、変形後の格子全体を含む境界を設定します。高さの定義を変えた場合は、頂点と境界を同じ `tick` で更新します。

「1ディスパッチ」は `tick` 1回に対する契約です。描画命令は後続の `renderer.render` が発行します。SDF メッシュでも同じ順序で、追加で[間接描画の引数を初期化](sdf-mesh.md)します。初期範囲は WebGPU での通常の描画です。GPU 上の実形状を使う CPU 側の `Raycaster`、物理判定、影用の描画パスは将来の対応です。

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

`gridSurface` と `heightProfile` は、[衝突判定](collision.md)の `DynamicMeshCollider.fromMesh()` がメッシュと同じ高さ場を CPU で評価するために使います。どちらも検証済みで凍結したスナップショットです。
