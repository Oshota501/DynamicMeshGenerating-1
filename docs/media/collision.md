# 衝突判定（DynamicMeshCollider）

`DynamicMeshCollider` は、`DynamicMeshGenerator` が描画するのと同じ高さ場 `h(u, v, t)` を CPU で評価し、球との接触を求めます。GPU の頂点バッファーを読み戻さずに、波打つ床に球を落として転がしたり、せり上がる波で押し上げたりできます。

ライブラリーが担当するのは接触情報の計算だけです。重力、摩擦、反発、物体の位置や速度の更新は、呼び出し側か既存の物理エンジンが行います。

## 型

`Vec3` は[形状データと SDF](field.md#型)で定義します。

```ts
/** Provides contact queries against a surface at a specified time. */
export interface Collidable {
  /** Returns the contact with a sphere, if one exists. */
  contactSphere(sphere: SphereQuery, timeSeconds: number): Contact | null
}

export interface SphereQuery {
  readonly center: Vec3   // ワールド座標の中心
  readonly radius: number // 正の半径
}

export interface Contact {
  readonly point: Vec3           // 球の中心に最も近い表面上の点
  readonly normal: Vec3          // 単位法線。表面の外向き（高さが増える側）
  readonly penetration: number   // めり込み量（0 以上）
  readonly surfaceVelocity: Vec3 // 接触点での表面の速度
}

export class DynamicMeshCollider implements Collidable {
  constructor(options: DynamicMeshColliderOptions)
  static fromMesh(mesh: DynamicMeshGenerator, options?: { bounded?: boolean }): DynamicMeshCollider
  readonly bounded: boolean
  setProfile(profile: HeightProfile): void
  setMatrixWorld(matrixWorld: MatrixLike): void
  contactSphere(sphere: SphereQuery, timeSeconds: number): Contact | null
}

export interface DynamicMeshColliderOptions {
  readonly surface: GridSurface      // メッシュと同じ格子（向きと大きさ）
  readonly profile: HeightProfile    // メッシュと同じ波とハイトマップ
  readonly matrixWorld?: MatrixLike  // ローカルからワールドへの変換。既定は単位行列
  readonly bounded?: boolean         // 既定 true。格子の外の接触を返さない
}
```

## 座標系・時刻・法線

- **座標系** — `contactSphere()` の入力と出力はすべてワールド座標、長さはシーンの単位です。表面はメッシュと同じローカル座標に置かれます（`xz` は `u, v` がローカルの `x, z`、高さが `+y`。`xy` は `u, v` が `x, y`、高さが `+z`）。`matrixWorld` は回転・平行移動・正の一様な拡大縮小だけを含む行列にします。せん断、鏡映、軸ごとに異なる拡大縮小は `RangeError` になります。
- **時刻** — 秒単位で、`DynamicMeshGenerator.tick()` に渡すのと同じ時計です。物理の固定タイムステップの時刻を渡し、描画にも同じ時刻を `tick()` で渡すと、球が見た目の床にぴったり乗ります。
- **法線** — 表面の外向き、つまり高さが増える側を向きます。球の中心が表面の下に沈んでいても、法線は上向きのままで、`penetration` が半径より大きくなります。球を `normal * penetration` だけ動かすと表面から離れます。
- **めり込み量** — `radius - 符号付き距離`。符号付き距離は表面から球の中心までの距離で、表面の下では負です。接触していないときは `null` を返すため、`penetration` は常に 0 以上です。
- **表面速度** — 高さ場の頂点は高さの軸に沿ってだけ動くため、`∂h/∂t` をその軸の向きに変換した速度です。物体の変換行列自体の動きは含みません。反発や摩擦は、球の速度から `surfaceVelocity` を引いた相対速度で計算します。

## 最も近い点の求め方

球の中心から接平面への射影を繰り返して、表面上の最も近い点を求めます（最大 24 回）。平面では 1 回で正確に求まり、なめらかな波でも数回で収束します。曲率半径が球の半径より小さく折れ曲がった面では、局所的に最も近い点を返します。高さと傾きは `evaluateHeightDerivatives(profile, u, v, t)` で求めます。GPU が法線に使うのと同じ勾配で、ハイトマップのマス内では双一次補間の微分、ハイトマップの外ではクランプした軸の傾きを 0 とします。

`bounded`（既定 `true`）のときは、最も近い点が格子の範囲（ローカル原点の周りの `±size / 2`）の外にある接触を返しません。描画したメッシュの縁から球が落ちるようにするためです。`false` にすると、高さ関数と同じく面が無限に続くものとして扱います。

## メッシュに追従する

```ts
import { DynamicMeshCollider, DynamicMeshGenerator } from 'dynamic-mesh-generating'

const floor = new DynamicMeshGenerator({ renderer, surface, profile })
scene.add(floor)
floor.updateMatrixWorld()
const collider = DynamicMeshCollider.fromMesh(floor)

// 固定タイムステップの中で
const contact = collider.contactSphere({ center: [x, y, z], radius: 0.3 }, time)
if (contact) {
  // contact.normal の向きに contact.penetration だけ押し戻し、
  // contact.surfaceVelocity に対する相対速度のうち表面に向かう成分を打ち消す
}
floor.tick(time)
```

`fromMesh()` で作ったコライダーは、問い合わせのたびにメッシュの最新のプロファイル（`setProfile()` で渡し、まだ `tick()` していないものを含む）と現在の `matrixWorld` を読みます。メッシュを動かしたら `updateMatrixWorld()` を呼びます。この場合、プロファイルや行列の変更はメッシュ側で行い、コライダーの `setProfile()` と `setMatrixWorld()` はエラーになります。メッシュを使わずにデータだけから作る場合は `new DynamicMeshCollider({ surface, profile, matrixWorld })` を使います。

この情報のため、`DynamicMeshGenerator` に読み取り専用の `gridSurface` と `heightProfile` を追加しました（SDF メッシュではどちらも `null`）。

## 今後の拡張

初期対応は高さ場と球の接触だけです。SDF や任意の三角形メッシュとの接触は、`Collidable` の別の実装として追加を検討します。

## サンプル

`examples/physics.html` は、波打つ床に球を落とすサンプルです。物理の更新は `examples/src/physics/simulation.ts` にあり、ライブラリーの外で 1/120 秒の固定タイムステップで計算します。

- 重力で落ちた球が床で弾み（反発係数 0.35、遅いときは弾まずに止まる）、クーロン摩擦で滑りが止まって、傾きに沿って転がります。転がる球の角速度も同じ摩擦の力積から求めるため、球の模様が進む向きに回転します。
- 進む波（うねり）が来ると、接触点の `surfaceVelocity` が上向きになり、相対速度が表面に向かわないように球が押し上げられます。
- 球どうしの衝突、縁から落ちた球の再配置も行います。クリックした場所に球を落とし、R キーで球をまとめて追加します。

`npm test` の `test/physics-example.test.ts` で、平らな床で球が静止すること、斜面を滑らずに転がること（加速度が `5/7 g sinθ`、`|ω| r` が速さと一致）、うねりで球が押し上げられることを確認しています。
