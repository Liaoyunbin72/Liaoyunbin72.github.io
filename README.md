# 我的个人博客 / 作品集站点

一个基于纯 HTML / CSS / JavaScript 构建的静态站点，零依赖、免构建，可直接部署到 GitHub Pages，**完全免费**。

## ✨ 特性

- 📱 完全响应式，适配手机 / 平板 / 桌面
- 🌙 亮 / 暗主题切换，自动记忆偏好
- ✨ 滚动淡入动画、打字机特效、平滑滚动
- 📝 包含首页、作品集、博客列表、文章详情等完整页面
- 🚀 无需构建工具，提交即部署

## 📁 站点结构

```
my-site/
├── index.html              # 首页（Hero / 关于 / 作品集 / 文章 / 联系）
├── blog.html               # 博客列表页
├── posts/                  # 文章详情页
│   ├── react-hooks.html
│   ├── performance.html
│   └── github-pages.html
└── assets/
    ├── css/style.css       # 全部样式
    └── js/main.js          # 交互脚本
```

## 🚀 部署到 GitHub Pages（三步走）

### 第 1 步：创建仓库

1. 登录 [GitHub](https://github.com)，点击右上角 **`+` → New repository**。
2. 仓库名称填写：`你的用户名.github.io`
   - ⚠️ 必须严格使用这个格式！把 `你的用户名` 替换成你的实际 GitHub 用户名。
   - 例如用户名是 `zhangsan`，仓库名就是 `zhangsan.github.io`。
3. 可见性选择 **Public**。
4. 勾选 **Add a README file**（可选，方便初始化）。
5. 点击 **Create repository**。

### 第 2 步：上传站点文件

**方式 A：网页端直接上传（最简单，推荐新手）**

1. 进入刚创建的仓库，点击 **Add file → Upload files**。
2. 把本项目中 `my-site/` 目录下的**所有内容**（包括 `assets` 文件夹、`posts` 文件夹、`index.html`、`blog.html`）全部拖入上传区域。
   - ⚠️ 注意：上传的是文件夹**里面的内容**，不是 `my-site` 文件夹本身。
3. 填写提交信息，如 `Initial commit`，点击 **Commit changes**。

**方式 B：使用 Git 命令（推荐开发者）**

```bash
# 1. 克隆仓库到本地
git clone https://github.com/你的用户名/你的用户名.github.io.git

# 2. 进入仓库目录
cd 你的用户名.github.io

# 3. 把本项目的所有文件复制到该目录（复制 my-site/ 里的内容）

# 4. 提交并推送
git add .
git commit -m "Initial commit"
git push
```

### 第 3 步：开启 GitHub Pages

1. 进入仓库页面，点击 **Settings** 标签。
2. 在左侧菜单找到 **Pages**（在 "Code and automation" 分组下）。
3. 在 **Build and deployment** 区域：
   - **Source** 选择：**Deploy from a branch**
   - **Branch** 选择：`main`（或 `master`），目录选 **`/ (root)`**
   - 点击 **Save**。
4. 等待 1–10 分钟完成部署。

### ✅ 完成！

访问 **`https://你的用户名.github.io`**，就能看到你的个人网站了。

> 之后每次 `git push` 更新文件，网站会在几分钟内自动更新 —— 这就是「提交即部署」。

## 🎨 自定义你的站点

在正式发布前，建议把示例内容替换成你自己的：

| 文件 | 需要修改的内容 |
|------|--------------|
| `index.html` | 姓名（李明）、简介、技能标签、项目卡片、社交链接、邮箱 |
| `blog.html` | 文章列表、分类、标签 |
| `posts/*.html` | 文章正文内容 |
| `assets/css/style.css` | 品牌配色（`:root` 中的 `--primary`、`--gradient` 等变量） |
| `assets/js/main.js` | 打字机词语（第 4 节的 `words` 数组） |

💡 **快速替换技巧**：用编辑器全局搜索「李明」和「example.com」，批量替换成你自己的信息。

## 🌐 绑定自定义域名（可选）

如果你拥有自己的域名（如 `example.com`）：

1. 在仓库根目录创建一个名为 `CNAME` 的文件（无扩展名），内容为你的域名，例如：
   ```
   example.com
   ```
2. 在域名服务商的 DNS 管理后台，添加一条 **CNAME** 记录：
   - 主机记录：`www`（或 `@`）
   - 记录值：`你的用户名.github.io`
3. 在 GitHub 仓库 Settings → Pages → Custom domain 中填入你的域名并保存。
4. 等待 DNS 生效后，即可用你的专属域名访问。

## ❓ 常见问题

**Q：访问页面显示 404？**
A：确认仓库名是否严格为 `用户名.github.io`，且 `index.html` 位于仓库根目录。首次部署可能需要等待几分钟。

**Q：修改后网站没更新？**
A：GitHub Pages 部署有几分钟延迟，可到仓库 **Actions** 标签查看部署状态。

**Q：可以放个人资料页（Profile README）吗？**
A：可以。另建一个与用户名同名的仓库（如 `zhangsan`），在其中创建 `README.md`，内容会显示在你的 GitHub 主页顶部，与本站互不冲突。

## 📄 许可

自由使用，随意修改。祝你搭建愉快！🎉
