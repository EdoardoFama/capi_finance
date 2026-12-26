import { describe, expect, it } from 'vitest';
import { detectPwaEnvironment } from '../src/pwa';

describe('detectPwaEnvironment', () => {
  it('detecta Chrome no iPhone com iOS 17+ (CriOS) como suportando instalação via Compartilhar', () => {
    const ua =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1';
    const env = detectPwaEnvironment(ua, 5, 'iPhone');

    expect(env.isIos).toBe(true);
    expect(env.isIpad).toBe(false);
    expect(env.isAndroid).toBe(false);
    expect(env.isMobile).toBe(true);
    expect(env.iosBrowser).toBe('chrome');
    expect(env.iosVersion).toEqual({ major: 17, minor: 5 });
    expect(env.supportsThirdPartyIosInstall).toBe(true);
  });

  it('detecta Chrome no iPhone com iOS < 16.4 como exigindo Safari', () => {
    const ua =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 15_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/114.0.5735.124 Mobile/15E148 Safari/604.1';
    const env = detectPwaEnvironment(ua, 5, 'iPhone');

    expect(env.isIos).toBe(true);
    expect(env.iosBrowser).toBe('chrome');
    expect(env.iosVersion).toEqual({ major: 15, minor: 6 });
    expect(env.supportsThirdPartyIosInstall).toBe(false);
  });

  it('detecta Safari no iPhone corretamente', () => {
    const ua =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
    const env = detectPwaEnvironment(ua, 5, 'iPhone');

    expect(env.isIos).toBe(true);
    expect(env.iosBrowser).toBe('safari');
    expect(env.iosVersion).toEqual({ major: 18, minor: 1 });
  });

  it('detecta iPadOS / iPhone em modo desktop (UA Macintosh + touch)', () => {
    const ua =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.6422.80 Safari/604.1';
    const env = detectPwaEnvironment(ua, 5, 'MacIntel');

    expect(env.isIos).toBe(true);
    expect(env.isIpad).toBe(true);
    expect(env.iosBrowser).toBe('chrome');
    expect(env.supportsThirdPartyIosInstall).toBe(true);
  });

  it('detecta navegador interno no iOS (WhatsApp / Instagram / WKWebView)', () => {
    const igUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21E219 Instagram 329.0.0.23.91';
    expect(detectPwaEnvironment(igUa, 5, 'iPhone').iosBrowser).toBe('in_app');

    const wkWebViewUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    expect(detectPwaEnvironment(wkWebViewUa, 5, 'iPhone').iosBrowser).toBe('in_app');
  });

  it('detecta Chrome no Android sem confundir com iOS', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
    const env = detectPwaEnvironment(ua, 5, 'Linux armv8l');

    expect(env.isIos).toBe(false);
    expect(env.isAndroid).toBe(true);
    expect(env.isMobile).toBe(true);
    expect(env.iosBrowser).toBeNull();
  });

  it('detecta macOS desktop (sem touch) como não-iOS', () => {
    const ua =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
    const env = detectPwaEnvironment(ua, 0, 'MacIntel');

    expect(env.isIos).toBe(false);
    expect(env.isMobile).toBe(false);
    expect(env.iosBrowser).toBeNull();
  });
});
