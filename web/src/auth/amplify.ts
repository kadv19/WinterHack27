import { Amplify } from "aws-amplify";

type AmplifyOutputsLike = {
  auth?: {
    user_pool_id?: string;
    aws_region?: string;
    user_pool_client_id?: string;
  };
};

function getEnv(name: keyof ImportMetaEnv): string | undefined {
  const v = import.meta.env[name];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

async function loadOutputs(): Promise<AmplifyOutputsLike | null> {
  // Optional file: may not exist. Use Vite's glob so missing file doesn't break build.
  const modules = import.meta.glob<{ default?: AmplifyOutputsLike }>(
    [
      /* @vite-ignore */ "../../amplify_outputs.json",
      /* @vite-ignore */ "../../../amplify_outputs.json",
    ],
    { eager: false },
  );
  for (const loader of Object.values(modules)) {
    try {
      const mod = await loader();
      const data = (mod.default ?? mod) as AmplifyOutputsLike;
      if (data?.auth?.user_pool_id) return data;
    } catch {
      // ignore missing/invalid outputs file
    }
  }
  return null;
}

let configured = false;

export async function configureAmplify(): Promise<{ configured: boolean; mock: boolean }> {
  if (configured) return { configured: true, mock: false };

  const mock = getEnv("VITE_USE_MOCK") === "true";
  const outputs = await loadOutputs();

  if (outputs?.auth?.user_pool_id && outputs.auth.user_pool_client_id) {
    Amplify.configure({
      Auth: {
        Cognito: {
          userPoolId: outputs.auth.user_pool_id,
          userPoolClientId: outputs.auth.user_pool_client_id,
        },
      },
    });
    configured = true;
    return { configured: true, mock };
  }

  const userPoolId = getEnv("VITE_USER_POOL_ID");
  const userPoolClientId = getEnv("VITE_USER_POOL_CLIENT_ID");
  const region = getEnv("VITE_USER_POOL_REGION") || "us-east-1";

  if (userPoolId && userPoolClientId) {
    Amplify.configure({
      Auth: {
        Cognito: {
          userPoolId,
          userPoolClientId,
          // Amplify infers region from pool id in many cases, but keep fallback explicit via config shape.
          // (Cognito config accepts region in some setups; if absent Amplify derives from pool id.)
          // @ts-expect-error - region is accepted at runtime for Cognito config; typings vary by Amplify version
          region,
        },
      },
    });
    configured = true;
    return { configured: true, mock };
  }

  // No real auth config. In mock mode the app uses a local mock session.
  return { configured: false, mock };
}

export function isMockMode(): boolean {
  return getEnv("VITE_USE_MOCK") === "true";
}
