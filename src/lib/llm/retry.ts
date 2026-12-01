export interface RateLimitRetryOptions {
  attempts?: number;
  /** 每次重试前的等待时间；默认 6 秒、15 秒。 */
  delays?: number[];
}

export function isRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /429|rpm|tpm|rate.?limit|too many requests|限流/i.test(message);
}

/** 只对限流错误重试；连续 attempts 次仍失败时，错误信息里明确告知已重试次数和原因。 */
export async function withRateLimitRetry<T>(
  work: () => Promise<T>,
  label: string,
  options: RateLimitRetryOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const delays = options.delays ?? [6_000, 15_000];
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      lastError = error;
      if (!isRateLimitError(error) || attempt === attempts) break;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt - 1] ?? 15_000));
    }
  }

  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  if (isRateLimitError(lastError)) {
    throw new Error(`${label}失败：模型接口限流（RPM/TPM），已重试 ${attempts} 次。${reason}`);
  }
  throw lastError instanceof Error ? lastError : new Error(reason);
}
