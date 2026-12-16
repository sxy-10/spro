import { isIP } from 'node:net';

/** The caller supplies an operation-specific list. Redirects must be disabled at the call site. */
export function externalHttpsUrl(input: string, allowedHosts: readonly string[]): URL {
  const url = new URL(input);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash
      || !host.includes('.') || isIP(host) || !allowedHosts.includes(host)) {
    throw new Error('外部请求地址不在允许的 HTTPS 主机列表中');
  }
  return url;
}

export function configuredHosts(value: string | undefined): string[] {
  return (value ?? '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
}
