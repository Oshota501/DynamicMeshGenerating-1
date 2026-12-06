# 形状データと SDF

形状は TypeScript の判別共用体で表します。JSON に保存するデータは、形状の種類を表す文字列、数値、配列とオブジェクトで構成します。球の寸法を変える操作や二つの球を合成する操作は、同じデータ形式で記述できます。

## 型

`SurfaceOrientation` と `HeightProfile` は[高さ場の API](height-field.md)で定義します。

```ts
export type Vec2 = readonly [x: number, y: number]
export type Vec3 = readonly [x: number, y: number, z: number]
export type Quaternion = readonly [x: number, y: number, z: number, w: number]

export interface Bounds3 {
  readonly min: Vec3
  readonly max: Vec3
}

export type SdfNode =
  | { readonly kind: 'sphere'; readonly radius: number }
  | { readonly kind: 'box'; readonly halfExtents: Vec3 }
  | { readonly kind: 'plane'; readonly normal: Vec3; readonly offset: number }
  | {
      readonly kind: 'heightSurface'
      readonly orientation: SurfaceOrientation
      readonly profile: HeightProfile
    }
  | {
      readonly kind: 'transform'
      readonly translation?: Vec3
      readonly rotation?: Quaternion
      readonly scale?: number
      readonly child: SdfNode
    }
  | {
      readonly kind: 'union' | 'intersection' | 'subtract'
      readonly a: SdfNode
      readonly b: SdfNode
    }
  | {
      readonly kind: 'smoothUnion'
      readonly a: SdfNode
      readonly b: SdfNode
      readonly radius: number
    }
```

## 座標と評価

距離は Three.js のシーンと同じ長さの単位で指定します。評価点 `p` は形状のローカル座標です。評価値が負なら内側、ゼロなら表面、正なら外側を表します。

| 種類 | 評価とパラメーター |
| --- | --- |
| `sphere` | 原点中心。評価値は `length(p) - radius`。 |
| `box` | 原点中心で各軸に沿った箱。`halfExtents` は中心から各面までの距離。`q = abs(p) - halfExtents` とすると、評価値は `length(max(q, 0)) + min(max(q.x, q.y, q.z), 0)`。 |
| `plane` | 単位法線 `normal` の平面。評価値は `dot(normal, p) - offset`。 |
| `heightSurface` | `orientation` で `p` を面内座標 `(u, v)` と法線方向の座標 `w` に対応づける。評価値は `w - height(u, v, timeSeconds)`。 |
| `transform` | 子のローカル点を `translation + rotation(scale * point)` で親座標に移す。評価時は逆変換を使い、子の評価値に `scale` を掛けて親の単位に戻す。 |
| `union` | `min(a, b)`。両方の形を合わせる。 |
| `intersection` | `max(a, b)`。両方の内側にある部分を残す。 |
| `subtract` | `max(a, -b)`。`a` から `b` の内側をくり抜く。 |
| `smoothUnion` | `k = radius`、`h = clamp(0.5 + 0.5 * (b - a) / k, 0, 1)` として `mix(b, a, h) - k * h * (1 - h)`。`mix(x, y, h) = x * (1 - h) + y * h`。 |

表の合成式で使う `a` と `b` は、同じ評価点における子ノードの評価値です。平面と高さ場は無限の半空間を表します。たとえば、波打つ壁に幅と厚みを与えるには、高さ場と箱を `intersection` で組み合わせます。

### 歩幅に使う上限

レイマーチングには、評価値の変化率の上限 `L`（リプシッツ定数の上界）をノードから計算して渡します。評価値の絶対値を `L` で割ると、理想的な数値計算ではゼロ面を飛び越えない歩幅になります。合成した場や高さ場でもこの規則を使います。

| ノード | `L` の上界 |
| --- | --- |
| 球、箱、平面 | `1` |
| 高さ場 | `sqrt(1 + Lh * Lh)`。`Lh` は[面内の傾斜上限](height-field.md#高さと傾斜の上限)。 |
| 合成 | `max(La, Lb)`。上記の多項式による `smoothUnion` も同じ。 |
| 平行移動、単位クォータニオンによる回転、一様拡大縮小 | 子と同じ上界。座標と評価値を対応する倍率で変換するため。 |

## 検証規則

- 数値は有限値に限定します。半径、すべての半寸法、一様スケール、合成の丸め半径は正の値です。
- 平面の法線と回転クォータニオンは単位長です。`transform` の省略値は移動ゼロ、回転なし、スケール `1` です。
- 形状は循環のない有限の木とします。`Bounds3` の各軸で `min < max` が必要です。
- 描画オブジェクトの作成や定義の差し替え時に検証します。不正な定義を受け取った場合は `RangeError` を送出します。

## 例

二つの球の間をなめらかにつないだ形です。`radius` を変えて接合部の丸みを調整できます。

```ts
const merged: SdfNode = {
  kind: 'smoothUnion',
  radius: 0.3,
  a: {
    kind: 'transform',
    translation: [-0.6, 0, 0],
    child: { kind: 'sphere', radius: 0.9 },
  },
  b: {
    kind: 'transform',
    translation: [0.6, 0, 0],
    child: { kind: 'sphere', radius: 0.9 },
  },
}
```

描画時の範囲と終了条件は[レイマーチングの API](raymarching.md)を参照してください。
