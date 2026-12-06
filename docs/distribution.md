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
- `three` と、その型定義 `@types/three` は `peerDependencies` に宣言し、テスト済みの同じバージョン範囲を指定します。ライブラリーとアプリで Three.js とその型を共有します。`dist/` の `.d.ts` は `three/webgpu` を参照するため、TypeScript の利用者には `@types/three` が必要です。開発用には `devDependencies` に同じ版を固定します。

### `@types/three` を peer dependency にする理由

- npm 7 以降は、省略可能でない peer dependency を自動でインストールします。そのため、`npm install github:Oshota501/DynamicMeshGenerating-1` だけで `three/webgpu` の型を解決できます。
- `dependencies` に置くと、アプリが範囲外の `@types/three` を使うとき、ライブラリー専用の複製が入れ子でインストールされます。アプリとライブラリーで `WebGPURenderer` などの型の宣言が別になり、互換性を失うことがあります。peer dependency なら型定義は一つに保たれ、範囲外の版は npm がインストール時の競合として報告します。
- `peerDependenciesMeta` で省略可能にすると、自動でインストールされません。この場合、型チェックは `TS7016: Could not find a declaration file for module 'three/webgpu'` で失敗します。

## リリース時の確認

1. リポジトリの外に空の npm プロジェクトを作り、上記の GitHub 指定でインストールします。`three` と `@types/three` は手動で追加しません。既定ブランチとリリースタグは、それぞれ新しいプロジェクトで確認します。
2. インストール先に JavaScript と型宣言が含まれ、パッケージ名から公開 API を読み込めることを確認します。上のインポート例を使う TypeScript ファイルを、`skipLibCheck` なしの `tsc --strict --target es2022 --module nodenext --noEmit` で型チェックします。Vite などのバンドラー向けに `--module esnext --moduleResolution bundler` でも確認します。
3. そのパッケージを使い、WebGPU 対応ブラウザーで[必須サンプル](development.md#サンプルコード)を起動して、各サンプルの動作を確認します。

手順 1 と 2 のインストールと型チェックは、`npm run test:package`（`scripts/check-package-types.mjs`）で自動化しています。このスクリプトは `npm pack` でパッケージを作ります。このとき `prepare` が `dist/` をビルドします。GitHub 指定のインストールでも、npm は同じ手順でパッケージを作ります。次に、一時ディレクトリの空の npm プロジェクトに tarball だけをインストールします。最後に、公開 API と three.js の型を使う `check.mts` を、リポジトリの TypeScript で上記の 2 通りの設定で型チェックします。失敗すると終了コード 1 を返します。`KEEP_PACKAGE_CHECK=1` を付けると一時ディレクトリを残します。依存関係や公開 API の型を変えたときと、リリースタグを付ける前に実行してください。

v0.1.0 で実装済みです。`three` と `@types/three` の peer dependency は、どちらもテスト済みの `^0.187.0`（0.187.x）です。
