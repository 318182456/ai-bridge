const delays = [60_000, 300_000, 900_000];
const running = new WeakSet();

export function cleanupPlan(account, error, attempts, now = Date.now()) {
  const state = account.robin_cleanup;
  const grpc = error?.robinDiagnostic?.grpc_status ?? error?.diagnostic?.grpc_status;
  const code = error?.code || "";
  let status = "waiting";
  if (state?.unknown !== false || !state.restore_enabled) status = "manual";
  else if (grpc === 16 || code === "backend_auth_required" ||
    /^google_auth_(invalid_grant|bad_authentication|needs_browser|captcha|device_verification_required)$/.test(code)) status = "auth";
  else if ([3, 5, 7, 9, 12].includes(grpc) || error?.status === 401) status = "manual";
  else if (attempts >= delays.length) status = "exhausted";
  const next_at = status === "waiting" ? new Date(now + delays[attempts]).toISOString() : null;
  return {status, attempts, next_at};
}

export function cleanupStatus(account) {
  if (account.grants?.robin !== "needs_conversation_cleanup") return null;
  const plan = account.robin_cleanup_retry;
  const attempts = plan?.attempts ?? 0;
  if (running.has(plan)) return {status:"running", attempts, next_at:null};
  if (!account.robin_cleanup?.restore_enabled || account.robin_cleanup.unknown !== false)
    return {status:"manual", attempts, next_at:null};
  return plan ?? null;
}

export async function recoverDue({accounts, backends, queue, verify, logger}, signal, clock = Date.now) {
  for (const item of await accounts.list()) {
    if (signal.aborted) return;
    if (item.grants?.robin !== "needs_conversation_cleanup") continue;
    const plan = cleanupStatus(item);
    if (plan && (plan.status !== "waiting" || Date.parse(plan.next_at) > clock())) continue;
    const id = item.id;
    try {
      await queue.add(async jobSignal => {
        const account = await accounts.get(id);
        const state = backends.get("robin").cleanupState(account);
        if (!state?.restore_enabled || state.unknown || jobSignal.aborted) return;
        if (!account.robin_cleanup_retry) {
          account.robin_cleanup_retry = cleanupPlan(account, account.robin_error, 0, clock());
          await accounts.put(account);
          return;
        }
        const current = cleanupStatus(account);
        if (current?.status !== "waiting" || !(Date.parse(current.next_at) <= clock())) return;
        // Reserve this attempt before I/O so a restart cannot reset the retry budget.
        const reserved = cleanupPlan(account, null, current.attempts + 1, clock());
        account.robin_cleanup_retry = reserved;
        running.add(reserved);
        try {
          await accounts.put(account);
          try {
            await verify({accounts, backends}, id, "robin", jobSignal);
          } catch (error) {
            if (account.grants?.robin !== "needs_conversation_cleanup") throw error;
            account.robin_cleanup_retry = cleanupPlan(account, error, reserved.attempts, clock());
            await accounts.put(account);
          }
        } finally {
          running.delete(reserved);
        }
      }, signal, {key:id, lane:"login", metadata:{kind:"verification", account_id:id, summary:"Robin 自动清理和校验"}});
    } catch {
      if (!signal.aborted) logger.warn("robin.recovery_failed", {account_id:id});
    }
  }
}

export function startRecovery(options) {
  const controller = new AbortController();
  let timer, work;
  function tick() {
    if (work || controller.signal.aborted) return;
    work = recoverDue(options, controller.signal)
      .catch(() => options.logger.warn("robin.recovery_scan_failed"))
      .finally(() => { work = null; });
  }
  async function close() {
    clearInterval(timer);
    controller.abort();
    await work;
  }
  options.server.once("listening", () => {
    timer = setInterval(tick, 10000);
    timer.unref();
    tick();
  });
  options.server.once("close", close);
  return {close};
}
