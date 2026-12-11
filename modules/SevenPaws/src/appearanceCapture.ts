export async function exportAppearancePng(dataUrl: string, name: string, copy: boolean) {
  if (!dataUrl) throw new Error('小猫预览尚未就绪，请稍后重试。');
  if (copy) {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      throw new Error('当前环境无法复制图片，请使用保存 PNG。');
    }
    const png = fetch(dataUrl).then(response => response.blob());
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return;
  }
  const link = document.createElement('a');
  link.download = (name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || '桌面小猫') + '.png';
  link.href = dataUrl;
  document.body.append(link);
  link.click();
  link.remove();
}
