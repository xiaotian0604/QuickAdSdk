import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

globalThis.XMLHttpRequest = class MockXMLHttpRequest {
  constructor() {
    this.status = 200;
    this.timeout = 0;
    this.onload = null;
    this.onerror = null;
    this.ontimeout = null;
  }

  open() {}
  setRequestHeader() {}

  send() {
    queueMicrotask(() => {
      this.onload?.();
    });
  }
};

const {
  AdSDK,
  AdType,
  RewardedVideoAd,
  RewardedVideoState,
} = await import('../dist/ad-sdk.js');

const wait = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

class RecordingAdapter {
  constructor() {
    this.requested = [];
    this.destroyedIds = [];
    this.nativeShowReports = [];
    this.nativeClickReports = [];
    this.instanceSeq = 0;
    this.failRequests = false;
    this.failShows = false;
  }

  async requestAd(adType, slot) {
    this.requested.push({ adType, slotId: slot.id });

    if (this.failRequests) {
      throw new Error('request_failed');
    }

    return {
      adType,
      slotId: slot.id,
      ecpm: slot.estimatedEcpm || 100,
      raw: { adUnitId: slot.id },
    };
  }

  async loadAd(adType, bidResult, context = {}) {
    const id = `${adType}:${bidResult.slotId}#${++this.instanceSeq}`;

    if (adType === AdType.NATIVE) {
      const count = context.nativeAdCount ?? 1;
      const ads = Array.from({ length: count }, (_, index) => ({
        adId: `${bidResult.slotId}_native_${index + 1}`,
        title: `Native ${index + 1}`,
        desc: 'Native 2.0 mock',
        imgUrlList: [`https://example.com/native-${index + 1}.png`],
        clickBtnTxt: '立即查看',
        materialType: 'large_image',
        interactionType: 'browse',
        hasPrivacy: true,
      }));

      return {
        id,
        adType,
        show() {},
        destroy: () => {
          this.destroyedIds.push(id);
        },
        getAds: () => ads,
        reportShow: async (adId) => {
          this.nativeShowReports.push(`${bidResult.slotId}:${adId}`);
        },
        reportClick: async (adId) => {
          this.nativeClickReports.push(`${bidResult.slotId}:${adId}`);
        },
      };
    }

    return {
      id,
      adType,
      show: ({ onClose, onError, onReward } = {}) => {
        if (this.failShows) {
          onError?.(new Error('show_failed'));
          return;
        }

        if (adType === AdType.REWARDED_VIDEO) {
          setTimeout(() => {
            onReward?.();
            onClose?.();
          }, 0);
          return;
        }

        setTimeout(() => {
          onClose?.();
        }, 0);
      },
      destroy: () => {
        this.destroyedIds.push(id);
      },
      setStyle: () => {},
      getStyle: () => context.bannerStyle ?? { width: 750, height: 120 },
    };
  }

  destroyAd(instance) {
    instance.destroy();
  }

  async reportNativeAdShow(slotId, adId) {
    this.nativeShowReports.push(`${slotId}:${adId}`);
  }

  async reportNativeAdClick(slotId, adId) {
    this.nativeClickReports.push(`${slotId}:${adId}`);
  }

  async preloadNativeAds(slot, adCount) {
    return Array.from({ length: adCount }, (_, index) => ({
      adId: `${slot.id}_native_${index + 1}`,
      title: `Native preload ${index + 1}`,
      desc: 'Native preload mock',
      imgUrlList: [`https://example.com/native-preload-${index + 1}.png`],
      clickBtnTxt: '查看',
      materialType: 'large_image',
      interactionType: 'browse',
      hasPrivacy: true,
    }));
  }
}

function createConfig(extra = {}) {
  return {
    appId: 'app_001',
    userId: 'user_001',
    mock: false,
    reportUrl: 'https://example.com/report',
    slotGroups: {
      main: [
        { id: 'slot_001', estimatedEcpm: 120 },
        { id: 'slot_002', estimatedEcpm: 90 },
      ],
    },
    ...extra,
  };
}

afterEach(async () => {
  AdSDK.destroy();
  await wait(5);
});

test('supports custom adapters outside quick app runtime', async () => {
  const adapter = new RecordingAdapter();

  await AdSDK.init(createConfig(), adapter);
  const instance = await AdSDK.loadAd(AdType.INTERSTITIAL, 'main');

  assert.match(instance.id, /^interstitial:slot_00[12]#/);
});

test('loadAd does not put the live instance back into the pool', async () => {
  const adapter = new RecordingAdapter();

  await AdSDK.init(createConfig(), adapter);
  const first = await AdSDK.loadAd(AdType.INTERSTITIAL, 'main');
  const second = await AdSDK.loadAd(AdType.INTERSTITIAL, 'main');

  assert.notEqual(first.id, second.id);
});

test('preload resolves slot groups instead of requesting the group id directly', async () => {
  const adapter = new RecordingAdapter();

  await AdSDK.init(createConfig(), adapter);
  await AdSDK.loadAd(AdType.INTERSTITIAL, 'main');
  await wait(20);

  assert.equal(adapter.requested.some(entry => entry.slotId === 'main'), false);
  assert.ok(adapter.requested.some(entry => entry.slotId === 'slot_001'));
  assert.ok(adapter.requested.some(entry => entry.slotId === 'slot_002'));
});

test('rewarded video can recover from the ERROR state on the next load', async () => {
  const adapter = new RecordingAdapter();
  adapter.failRequests = true;

  await AdSDK.init(createConfig(), adapter);
  const rewarded = RewardedVideoAd.getInstance();

  await assert.rejects(() => rewarded.load('main'));
  assert.equal(rewarded.getState(), RewardedVideoState.ERROR);

  adapter.failRequests = false;
  await rewarded.load('main');

  assert.equal(rewarded.getState(), RewardedVideoState.READY);
});

test('shown interstitial instances are released after close', async () => {
  const adapter = new RecordingAdapter();

  await AdSDK.init(createConfig(), adapter);
  const ad = AdSDK.createInterstitialAd('main');

  await ad.load();
  const loadedId = ad.readyInstance.id;
  await ad.show();

  assert.equal(ad.readyInstance, null);
  assert.ok(adapter.destroyedIds.includes(loadedId));
});

test('rewarded video destroys the consumed instance after close', async () => {
  const adapter = new RecordingAdapter();

  await AdSDK.init(createConfig(), adapter);
  const rewarded = RewardedVideoAd.getInstance();

  await rewarded.load('main');
  const loadedId = rewarded.readyInstance.id;
  rewarded.show();
  await wait(10);

  assert.equal(rewarded.getState(), RewardedVideoState.IDLE);
  assert.ok(adapter.destroyedIds.includes(loadedId));
});

test('native 2.0 returns structured data and reports show/click', async () => {
  const adapter = new RecordingAdapter();

  await AdSDK.init(createConfig(), adapter);
  const nativeAd = AdSDK.createNativeAd('main');

  const ads = await nativeAd.load(2);
  assert.equal(ads.length, 2);
  assert.equal(typeof ads[0].adId, 'string');
  assert.equal(typeof ads[0].title, 'string');

  await nativeAd.reportShow(ads[0].adId);
  await nativeAd.reportClick(ads[0].adId);

  assert.equal(adapter.nativeShowReports.length, 1);
  assert.equal(adapter.nativeClickReports.length, 1);
  assert.equal(adapter.nativeShowReports[0].endsWith(`:${ads[0].adId}`), true);
  assert.equal(adapter.nativeClickReports[0].endsWith(`:${ads[0].adId}`), true);
});

test('background gate blocks direct ad scheduling until app returns foreground', async () => {
  const adapter = new RecordingAdapter();

  await AdSDK.init(createConfig(), adapter);
  AdSDK.setAppForeground(false);

  await assert.rejects(() => AdSDK.loadAd(AdType.INTERSTITIAL, 'main'));

  AdSDK.setAppForeground(true);
  const instance = await AdSDK.loadAd(AdType.INTERSTITIAL, 'main');
  assert.match(instance.id, /^interstitial:slot_00[12]#/);
});

test('built-in mock profile supports native 2.0 data flow', async () => {
  await AdSDK.init(createConfig({
    mock: true,
    mockProfile: 'high_fill',
  }));

  const nativeAd = AdSDK.createNativeAd('main');
  const ads = await nativeAd.load(2);

  assert.equal(ads.length, 2);
  assert.equal(typeof ads[0].clickBtnTxt, 'string');
  assert.equal(Array.isArray(ads[0].imgUrlList), true);
});
