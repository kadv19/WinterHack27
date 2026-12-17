import path from "node:path";
import { fileURLToPath } from "node:url";
import { App, Stage } from "aws-cdk-lib";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const app = new App({
  outdir: path.join(HERE, "cdk.out"),
});

const stage = new Stage(app, "LocalSynthStage");

(globalThis as Record<string, unknown>).__AMPLIFY_PIPELINE_SCOPE__ = stage;

await import("./backend");

app.synth();
