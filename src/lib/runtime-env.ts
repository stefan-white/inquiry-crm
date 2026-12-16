function getEnv(name: string) {
  return process.env[name]?.trim();
}

export function getRequiredEnv(
  name: string,
  options?: {
    developmentFallback?: string;
  }
) {
  const value = getEnv(name);
  if (value) {
    return value;
  }

  if (process.env.NODE_ENV !== "production" && options?.developmentFallback) {
    return options.developmentFallback;
  }

  throw new Error(`环境变量 ${name} 未配置`);
}
