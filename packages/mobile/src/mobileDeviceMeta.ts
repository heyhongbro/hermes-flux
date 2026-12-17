function safeDecodeUaComponent(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  // gate-degrade: 非法 URL 编码 Token 回退原文，避免解析 UA 抛异常
  } catch {
    return raw.trim();
  }
}

/**
 * 解析移动端真实设备展示名称与系统大版本号（如 `Xiaomi 14 (Android 15)` / `Android 15`），
 * 优先采用原生层注入的 `HermesDevice/<name>/<release>`，缺省时从 WebView UA 合理回退。
 */
export function resolveMobileDeviceMeta(input: {
  currentPlatform: string;
  rawUserAgent: string;
}): { deviceLabel: string; osMajor?: string } {
  const uaRaw = String(input.rawUserAgent || '').trim();
  const uaLower = uaRaw.toLowerCase();
  const isAndroid =
    input.currentPlatform === 'android' || (input.currentPlatform === 'web' && uaLower.includes('android'));
  const isIos =
    input.currentPlatform === 'ios' || (input.currentPlatform === 'web' && /iphone|ipad|ipod/.test(uaLower));

  const trimLabel = (label: string): string => (label.length > 64 ? label.slice(0, 64).trim() : label);

  const nativeMatch = /HermesDevice\/([^\s/]+)(?:\/([^\s/]+))?/i.exec(uaRaw);
  if (nativeMatch) {
    const devName = safeDecodeUaComponent(nativeMatch[1] || '');
    const release = safeDecodeUaComponent(nativeMatch[2] || '');
    if (isAndroid) {
      const osMajor = release ? `Android ${release}` : 'Android';
      const deviceLabel = trimLabel(devName ? `${devName} (${osMajor})` : osMajor);
      return { deviceLabel, osMajor };
    }
    if (isIos) {
      const osMajor = release ? `iOS ${release}` : 'iOS';
      const deviceLabel = trimLabel(devName ? `${devName} (${osMajor})` : osMajor);
      return { deviceLabel, osMajor };
    }
    if (devName) {
      return { deviceLabel: trimLabel(devName), ...(release ? { osMajor: release } : {}) };
    }
  }

  if (isAndroid) {
    const verMatch = /Android\s+(\d+(?:\.\d+)?)/i.exec(uaRaw);
    const osVer = verMatch?.[1] || '';
    const osMajor = osVer ? `Android ${osVer}` : 'Android';
    const parenMatch = /\(([^)]*Android[^)]*)\)/i.exec(uaRaw);
    let model = '';
    if (parenMatch) {
      const segments = parenMatch[1]
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean);
      const lastSegment = segments[segments.length - 1] || '';
      const cleaned = lastSegment.replace(/\s+Build\/.*$/i, '').trim();
      if (
        cleaned &&
        !/^android\b/i.test(cleaned) &&
        !/^linux$/i.test(cleaned) &&
        cleaned !== 'K' &&
        !/^[a-z]{2}(?:-[A-Za-z0-9]+)*$/.test(cleaned)
      ) {
        model = cleaned;
      }
    }
    const deviceLabel = trimLabel(model ? `${model} (${osMajor})` : osVer ? osMajor : 'Android Device');
    return { deviceLabel, osMajor };
  }

  if (isIos) {
    const kind = /ipad/i.test(uaRaw) ? 'iPad' : 'iPhone';
    const verMatch = /(?:CPU\s+(?:iPhone\s+)?)?OS\s+(\d+(?:[._]\d+)?)/i.exec(uaRaw);
    const osVer = verMatch ? verMatch[1].replace(/_/g, '.') : '';
    const osMajor = osVer ? `iOS ${osVer}` : 'iOS';
    return { deviceLabel: trimLabel(`${kind} (${osMajor})`), osMajor };
  }

  return { deviceLabel: 'Mobile Web' };
}
