const messages: Record<string, string> = {
  // pages/files.tsx
  "复制直链": "Copy direct link",
  "分享": "Share",
  "重命名": "Rename",
  "移动到…": "Move to…",
  "复制到…": "Copy to…",
  "上传": "Upload",
  "新建文件夹": "New folder",
  "刷新": "Refresh",
  "已选择 {count} 项": "{count} selected",
  "移动": "Move",
  "复制": "Copy",
  "取消选择": "Clear selection",
  "返回上一级": "Back to parent folder",
  "此文件夹为空，拖拽文件到这里上传": "This folder is empty. Drag files here to upload.",
  "此文件夹为空": "This folder is empty",
  "松开以上传到当前文件夹": "Drop to upload to this folder",
  "复制到": "Copy to",
  "移动到": "Move to",
  "复制到此处": "Copy here",
  "移动到此处": "Move here",
  "确认删除？": "Delete permanently?",
  "将永久删除「{name}」，此操作无法撤销。": "\"{name}\" will be permanently deleted. This can't be undone.",
  "将永久删除选中的 {count} 项，此操作无法撤销。": "The {count} selected items will be permanently deleted. This can't be undone.",

  // components/files/destination-dialog.tsx
  "选择目标文件夹": "Choose a destination folder",
  "上一级": "Up one level",
  "没有子文件夹": "No subfolders",

  // components/files/preview-dialog.tsx
  "无法加载文件内容：{error}": "Couldn't load file contents: {error}",
  "文件过大，仅显示前 1 MB": "File is too large; showing the first 1 MB only",
  "该文件类型暂不支持预览": "Preview isn't available for this file type",
  "预览加载失败": "Failed to load preview",
  "类型": "Type",
  "路径": "Path",
  "文件夹": "Folder",
  "图片": "Image",
  "视频": "Video",
  "音频": "Audio",
  "文本": "Text",
  "代码": "Code",
  "PDF 文档": "PDF document",
  "Word 文档": "Word document",
  "演示文稿": "Presentation",
  "表格": "Spreadsheet",
  "压缩包": "Archive",
  "文件": "File",
  "文件过大，无法预览": "File is too large to preview",
  "不支持的表格格式": "Unsupported spreadsheet format",
  "该表格文件已加密，无法预览": "This spreadsheet is encrypted and can't be previewed",
  "该表格文件已损坏，无法解析": "This spreadsheet is corrupted and couldn't be parsed",
  "此工作表为空": "This worksheet is empty",
  "仅显示前 {rows} 行、{cols} 列": "Showing the first {rows} rows and {cols} columns only",

  // components/files/file-view.tsx
  "更多操作": "More actions",
  "全选": "Select all",
  "名称": "Name",
  "大小": "Size",
  "修改时间": "Modified",
  "选择 {name}": "Select {name}",

  // components/files/path-breadcrumb.tsx
  "全部文件": "All files",

  // components/files/name-dialog.tsx
  "确定": "OK",

  // components/files/share-dialog.tsx
  "永久有效": "Never expires",
  "保持当前有效期": "Keep current expiry",
  "1 小时": "1 hour",
  "1 天": "1 day",
  "{n} 天": "{n} days",
  "分享链接": "Share link",
  "提取码: {password}": "Access code: {password}",
  "提取码：{password}": "Access code: {password}",
  "提取码（可选）": "Access code (optional)",
  "留空则无需密码": "Leave blank for no access code",
  "留空则清除提取码": "Leave blank to remove the access code",
  "旧提取码无法回显，留空则保持不变": "Previous access code cannot be shown; leave blank to keep it",
  "随机生成": "Generate",
  "有效期": "Expires after",
  "完成": "Done",
  "创建分享": "Create link",
  "编辑分享": "Edit share",
  "分享设置已更新": "Share settings updated",

  // components/files/upload-panel.tsx
  "等待中": "Waiting",
  "上传中": "Uploading",
  "已完成": "Done",
  "失败": "Failed",
  "已取消": "Canceled",
  "正在上传 {count} 个文件": "Uploading files ({count})",
  "上传完成": "Uploads complete",
  "展开": "Expand",
  "收起": "Collapse",
  "关闭": "Close",

  // lib/upload.ts
  "网络错误": "Network error",
};

export default messages;
