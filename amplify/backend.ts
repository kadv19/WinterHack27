import { defineBackend } from "@aws-amplify/backend";
import { auth } from "./auth/resource";
import { createBlanketRunCore } from "./stack";

const backend = defineBackend({ auth });

const coreStack = backend.createStack("BlanketRunCore");
const core = createBlanketRunCore(coreStack, {
  userPool: backend.auth.resources.userPool,
  userPoolClient: backend.auth.resources.userPoolClient,
});

backend.addOutput({
  custom: {
    blanketRun: {
      apiUrl: core.apiUrl,
      userPoolId: backend.auth.resources.userPool.userPoolId,
      userPoolClientId: backend.auth.resources.userPoolClient.userPoolClientId,
      tables: core.tableNames,
    },
  },
});
