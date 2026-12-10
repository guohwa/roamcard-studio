# Roamcard Studio

虚拟驾照卡片生成器的静态演示版，部署在 GitHub Pages。

**线上地址：https://guohwa.github.io/**（另有项目页镜像 https://guohwa.github.io/roamcard-studio/ ）

## 说明

- 纯前端实现：角色资料生成、照片本地裁剪、Canvas 卡片绘制、模拟支付与 PNG 下载全部在浏览器完成。
- 订单仅保存在当前浏览器的 `localStorage`，不上传服务器，不产生真实扣款。
- 生成的卡片与信息均为虚构，**仅供娱乐与虚拟游戏，没有真实法律效力**，不能用于驾驶、身份验证或冒充真实证件。
- 照片仅在你明确授权后用于本地合成，不会发送到任何第三方服务。

## 本地预览

直接用浏览器打开 `index.html`，或在本目录运行任意静态服务器，例如：

```bash
python -m http.server 8000
```

然后访问 `http://localhost:8000`。
