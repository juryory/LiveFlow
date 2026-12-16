// Portable workflows contain processing definitions, never server file paths or run state.
export function portableWorkflow(project) {
  if (!project?.graph || !Array.isArray(project.graph.nodes) || !Array.isArray(project.graph.edges)) throw new Error('工作流文件缺少有效的节点和连线');
  const nodes = project.graph.nodes.filter(node => node?.kind !== 'media').map(node => {
    const data = {...node.data};
    if (data.attachmentAssetIds?.length) data.attachmentMissing = true;
    delete data.attachmentAssetIds;
    return {...node, data};
  });
  const ids = new Set(nodes.map(node => node.id));
  return {format: 'liveflow-workflow', version: 1, name: project.name,
    note: '仅包含处理节点、节点间连线和参数；素材与附件需重新上传并连接。',
    graph: {nodes, edges: project.graph.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target))}};
}
