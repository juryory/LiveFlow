import { toBlob } from 'html-to-image';

export async function exportCanvas(flow, name, theme) {
  const viewport = document.querySelector('.react-flow__viewport');
  const nodes = flow.getNodes().filter(node => !node.hidden);
  if (!viewport || !nodes.length) throw new Error('画布上还没有可导出的节点');
  await document.fonts.ready;
  const bounds = flow.getNodesBounds(nodes);
  const pad = 96;
  const width = Math.ceil(bounds.width + pad * 2);
  const height = Math.ceil(bounds.height + pad * 2);
  const pixelRatio = Math.min(2, 16000 / Math.max(width,height), Math.sqrt(48000000 / (width * height)));
  const blob = await toBlob(viewport, {
    width, height, pixelRatio, skipFonts: true,
    backgroundColor: theme === 'dark' ? '#19191c' : '#f7f8fa',
    style: {transformOrigin: '0 0', transform: 'translate(' + (pad-bounds.x) + 'px,' + (pad-bounds.y) + 'px)', overflow: 'visible'},
    filter: el => !el.classList?.contains('react-flow__nodesselection')
  });
  if (!blob || !blob.size) throw new Error('生成图片失败，请检查画布尺寸');
  const link = document.createElement('a');
  link.download = (name || 'LiveFlow') + '-画布.png';
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
