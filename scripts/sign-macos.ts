import { sign as signApplication, type SignOptions } from "@electron/osx-sign";

export default async function sign(options: SignOptions): Promise<void> {
  const identity = process.env.R3_CODESIGN_IDENTITY_HASH;
  await signApplication({
    ...options,
    ...(identity ? { identity, identityValidation: false, preAutoEntitlements: false } : {}),
    batchCodesignCalls: true,
  });
}
