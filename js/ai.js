import { getSetting, setSetting } from './storage.js';
import { IS_NATIVE_ANDROID } from './data.js';

export async function getAiCapability() {
  const enabled = IS_NATIVE_ANDROID ? false : await getSetting('aiEnabled', false);
  const supported = !IS_NATIVE_ANDROID && Boolean(navigator.gpu);
  return {
    enabled,
    supported,
    status: IS_NATIVE_ANDROID
      ? '安卓离线安装版未内置生成式模型；阅读、检索与规则辨证均可离线使用。'
      : !supported
      ? '此设备未提供 WebGPU，本地模型不可用；阅读、检索与规则辨证不受影响。'
      : enabled
        ? '实验入口已开启。模型与推理库需要另行下载，当前交付默认使用全离线规则版。'
        : '设备检测到 WebGPU。实验入口默认关闭，当前不下载模型、不执行生成。',
  };
}

export async function setAiEnabled(enabled) {
  const supported = Boolean(navigator.gpu);
  const value = Boolean(enabled && supported && !IS_NATIVE_ANDROID);
  await setSetting('aiEnabled', value);
  return value;
}
