# Examples

WebGPU 対応ブラウザーで動く `dynamic-mesh-generating` のサンプルです。

## 起動

```sh
npm install          # リポジトリのルートで実行
npm run examples     # http://localhost:5173/ を開く
```

サンプルは `dynamic-mesh-generating` をパッケージ名でインポートします。開発時は `vite.config.ts` がこの名前を `../src/index.ts` に向けます。`DMG_USE_PACKAGE=1 npm run examples` とすると、`node_modules` にインストールしたパッケージ（GitHub からインストールしたものなど）を使います。

## 対応ブラウザー

WebGPU が有効なブラウザー（Chrome / Edge 113 以降、Safari 26 以降、Firefox 141 以降の Windows 版など）。WebGPU が使えない場合は画面にメッセージを表示します。

## サンプルと期待する表示

| ページ | 期待する表示 |
| --- | --- |
| `sea.html` | テクスチャ画像なしの波打つ海。40×40 の水平な格子に 4 つの波を重ね、頂点と法線が毎フレーム更新されて、照明で波の凹凸が動いて見えます。 |
| `wall.html` | ハイトマップを編集できる壁。平らな壁に 1 秒ごとにブラシの編集を `patchHeightMap()` で書き込み、`setProfile()` で反映します。編集した箇所だけが盛り上がる／へこみます。クリックで凸、Shift+クリックで凹を追加できます。 |
| `spheres.html` | 融合して分離する二つの球。`fromSdf()` と `smoothUnion` で作った球が近づいて一つの表面につながり、離れると再び二つに分かれます。 |

どのページも、公開 API で `WebGPURenderer` を初期化し（`await renderer.init()`）、フレームループで `tick()` を呼んでから `renderer.render()` で描画します。URL に `?t=2` のように時刻を付けると、その時刻で止まった状態を表示します。
