# 图片库（Image Deck）

给 TauriTavern / SillyTavern 用的独立图片库插件：

- 自己建文件夹，把图片分门别类放进去
- 点一张图选中它，**你下一条消息会自动带上这张图**发给 AI
- 发完自动取消选中，不会一直挂着
- 图片和文件夹都存在本机

和「角色卡小库」是两套独立插件，可以同时装。

## 安装

### TauriTavern

1. 扩展抽屉 → **安装扩展**
2. 填这个仓库的 Git 地址，分支留空（或 `main`）
3. 装好后刷新页面

手动安装：把文件夹放到 `<数据目录>/default-user/extensions/image-deck/`。

### SillyTavern

把文件夹放进 `public/scripts/extensions/third-party/image-deck/`，刷新页面。

## 用法

1. 点屏幕**右侧边缘的图片小标签**（在角色卡标签下面一点），打开图片库
2. 默认有一个「默认」文件夹。点右上角 **文件夹+** 新建文件夹，点顶部文件夹切换
3. 点 **+** 一次选多张图片，会加到当前文件夹
4. 点一张图选中它（出现勾选和顶部提示条）
5. 正常发送你的下一条消息：图片会自动挂在你的消息上，和文字一起给 AI
6. 发完自动取消选中；不想带图了就点提示条上的「取消」

管理文件夹：点右上角 **铅笔** 进入管理状态，点文件夹名可以重命名，文件夹上的 × 可以删除（里面的图会移到「默认」）。

## 关于模型

图片会显示在你发的那条消息里。要让模型真的看到图：

- 模型本身支持看图
- Chat Completion 里的「媒体内联」保持开启（默认开）

## 数据存在哪

- `<数据目录>/_tauritavern/extension-store/image-deck/`
  - `kv/main/library.json`：文件夹和图片索引
  - `blobs/main/img_<salt>.<ext>`：图片文件
  - 发消息时上传的副本在 `user/images/image-deck/`
- 「当前选中哪张图」写在每个聊天的 metadata 里（`extensions.image-deck.armedImageId`）

## 已知限制

- 不支持 `.charx`，这是纯图片插件
- 图片一次只挂一张；要一次多张可以后续加
- 文件夹暂时不能拖动排序
- 隐形选中依赖酒馆的扩展提示和消息事件；如果某个前端版本不支持，会提示发图失败

## 开发

```
image-deck/
├── manifest.json
├── index.js
├── style.css
└── README.md
```

版本：0.1.0
