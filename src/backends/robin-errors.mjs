import {AppError} from "../common.mjs";

const rpcByPhase = {
  catalog: "GetUserStatus",
  quota: "GetUsageInfo",
  generation: "ProcessQuery",
  cleanup: "DeleteConversation",
};

export function robinError(error, phase, grpcStatus = null, reason = null) {
  if (!(error instanceof AppError)) return error;
  error.robinDiagnostic ??= {phase, rpc: error.code === "model_not_found" ? null : rpcByPhase[phase] ?? null, grpc_status: grpcStatus, reason};
  return error;
}

export function robinPreconditionReason(status, encodedMessage) {
  if (status !== 9 || typeof encodedMessage !== "string" || encodedMessage.length > 1024) return null;

  // Return fixed labels only. grpc-message is untrusted and may include account or request data.
  let message;
  try { message = decodeURIComponent(encodedMessage); } catch { return null; }
  if (/\b(?:please accept|must accept|need to accept|required to accept|must agree to|need to agree to|acceptance of|consent to)\b.{0,60}\b(?:terms of service|terms of use|ToS)\b|\b(?:terms of service|terms of use|ToS)\b.{0,60}\b(?:not accepted|not agreed|consent required)\b/i.test(message))
    return "上游提示需要确认服务条款";
  if (/\b(?:model|mode)\b.{0,60}\b(?:not eligible|ineligible|not available for (?:this|your) account)\b|\b(?:not eligible|ineligible)\b.{0,60}\b(?:model|mode)\b/i.test(message))
    return "上游提示账号不符合该模型的使用条件";
  return null;
}
