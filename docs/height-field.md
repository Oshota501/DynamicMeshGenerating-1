# 高さ場の API

高さ場は、面の座標 `(u, v)` と時刻から高さ `h(u, v, t)` を求める仕組みです。波で面全体を動かし、ハイトマップで任意の部分の高さを編集できます。

## 型と公開関数

`Vec2` は[形状データと SDF](field.md#型)で定義します。

```ts
export type SurfaceOrientation = 'xz' | 'xy'

export interface Wave {
  readonly amplitude: number
  readonly wavelength: number
  readonly direction: Vec2
  readonly speed: number
  readonly phase?: number
}

export interface HeightMap {
  readonly resolution: readonly [columns: number, rows: number]
  readonly origin: Vec2
  readonly size: Vec2
  readonly samples: readonly number[]
}

export interface HeightMapPatch {
  readonly start: readonly [column: number, row: number]
  readonly size: readonly [columns: number, rows: number]
  readonly samples: readonly number[]
}

export interface HeightProfile {
  readonly waves: readonly Wave[]
  readonly heightMap?: HeightMap
}

export declare function patchHeightMap(map: HeightMap, patch: HeightMapPatch): HeightMap
```

## 座標とサンプリング

| `orientation` | ローカル点から `(u, v, w)` への対応 | 高さ `h` の頂点 |
| --- | --- | --- |
| `xz` | `(x, z, y)` | `(u, h, v)`。海や床に使う。 |
| `xy` | `(x, y, z)` | `(u, v, h)`。壁に使う。 |

`u`、`v`、高さ、波長はシーンと同じ長さの単位です。時刻は秒、位相はラジアン、波の速度は長さ毎秒です。各波の高さは次の式で求めます。`direction` は長さ1の方向ベクトルです。

```text
theta = (2π / wavelength) * (dot(direction, [u, v]) - speed * timeSeconds)
        + phase
waveHeight = amplitude * sin(theta)
height = sum(waveHeight) + mapHeight
```

`phase` の省略値は `0`、ハイトマップを省略した場合の `mapHeight` は `0` です。`speed` は負の値も指定できます。

ハイトマップの `origin` は最初のサンプルの座標で、`origin + size` が最後のサンプルの座標です。サンプルは行優先で、`samples[row * columns + column]` に格納します。範囲内の値は双線形補間で求め、範囲外は最寄りの境界座標にクランプします。メッシュの分割数とハイトマップの解像度は独立です。

## 編集

`patchHeightMap` は指定した矩形を置換した新しいハイトマップを返します。`start` はゼロ始まりで、パッチのサンプルも行優先です。ブラシの入力をまとめて矩形にし、結果を含む `HeightProfile` をメッシュの `setProfile` またはレイマーチングの `setField` に渡せます。

```ts
const map: HeightMap = {
  resolution: [3, 3],
  origin: [-1, -1],
  size: [2, 2],
  samples: [
    0, 0, 0,
    0, 0, 0,
    0, 0, 0,
  ],
}

const profile: HeightProfile = {
  waves: [{ amplitude: 0.2, wavelength: 2, direction: [1, 0], speed: 0.5 }],
  heightMap: patchHeightMap(map, {
    start: [1, 1],
    size: [1, 1],
    samples: [0.4],
  }),
}
```

検証ではすべての値が有限であること、波長とマップの各辺の長さが正であることを確認します。マップの各解像度は2以上の整数です。パッチの幅と高さは正の整数で、置換範囲全体がマップ内に収まる必要があります。サンプル数はいずれも幅と高さの積です。不正な入力には `RangeError` を送出します。

## 高さと傾斜の上限

- 高さの絶対値の上限は、各波の振幅の絶対値の合計と、マップのサンプルの最大絶対値の和です。この値を動的メッシュの描画範囲の計算に使います。
- 波の傾斜の上限は、各波の `abs(amplitude) * 2π / wavelength` の合計です。
- マップの `u` と `v` の傾斜上限 `Mu` と `Mv` は、各方向の隣接サンプル間の最大絶対差を、その方向のサンプル間隔で割って求めます。双線形補間と境界クランプを含むマップ全体の傾斜上限は `sqrt(Mu * Mu + Mv * Mv)` です。これを波の傾斜上限に足した値を `Lh` とします。
