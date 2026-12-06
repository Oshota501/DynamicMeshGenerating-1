# npm 配布要件

初回リリースでは、GitHub 上のリポジトリを npm の依存関係として指定できるようにします。既定ブランチとリリースタグをインストール対象にします。npm レジストリへの公開は任意です。

## インストールとインポート

リポジトリに読み取り権限がある利用者は、アプリのディレクトリで次のコマンドを実行できます。

```sh
npm install github:Oshota501/DynamicMeshGenerating-1
```

リリースタグを指定すると、使う版を固定できます。タグ名は例です。

```sh
npm install github:Oshota501/DynamicMeshGenerating-1#v0.1.0
```

インストールした API は `package.json` の `name` でインポートします。この設計では `dynamic-mesh-generating` を使います。

```ts
import { DynamicMeshGenerator, type HeightProfile } from 'dynamic-mesh-generating'
```

## パッケージ構成

- リポジトリのルートに `package.json` を置きます。`name`、対応 Node.js の範囲、`exports` を定義し、パッケージのルートから ESM の JavaScript と TypeScript 型宣言を解決できるようにします。
- TypeScript のビルドは `dist/` に JavaScript と `.d.ts` を出力します。Git から取得したソースを npm がパッケージ化する際に `prepare` からビルドを実行し、生成物をインストール対象に含めます。TypeScript とビルドツールは、この処理で npm が取得できるよう `devDependencies` に記載します。
- `three` は `peerDependencies` に宣言し、テスト済みのバージョン範囲を指定します。ライブラリーとアプリで Three.js を共有します。

## リリース時の確認

1. リポジトリの外に空の npm プロジェクトを作り、上記の GitHub 指定でインストールします。既定ブランチとリリースタグは、それぞれ新しいプロジェクトで確認します。
2. インストール先に JavaScript と型宣言が含まれ、パッケージ名から公開 API を読み込めることを確認します。上のインポート例を実際の TypeScript アプリで型チェックします。
3. そのパッケージを使い、WebGPU 対応ブラウザーで[必須サンプル](development.md#サンプルコード)を起動して、各サンプルの動作を確認します。

v0.1.0 で実装済みです。`three` の peer dependency はテスト済みの `^0.187.0`（0.187.x）です。
