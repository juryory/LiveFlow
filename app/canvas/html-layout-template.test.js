const test=require('node:test'),assert=require('node:assert/strict');
const {buildTemplateGraph,templates}=require('./templates');
const {normalizeGraph,executionPlan,definitions}=require('./graph');
const {parameterSchema,normalizeParameters,promptPreview}=require('./parameters');
test('universal template includes an editable HTML prompt and model layout to PNG branch by default',()=>{
 const source={id:'source',name:'fixture.mp4',type:'video',format:'mp4',collection:false};
 const graph=normalizeGraph(buildTemplateGraph('live_universal',{},source),[source]);
 assert.equal(graph.nodes.length,24);assert.equal(executionPlan(graph).length,24);
 const get=id=>graph.nodes.find(node=>node.id===`live-${id}`);
 assert.equal(get('html-article').data.scriptKey,'html_layout');
 assert.equal(get('prompt-html').data.parameters.text,promptPreview('html_article').defaultPrompt);
 assert.ok(graph.edges.some(edge=>edge.source==='live-prompt-html'&&edge.target==='live-html-article'&&edge.targetHandle==='prompt'));
 assert.ok(graph.edges.some(edge=>edge.source==='live-html-article'&&edge.target==='live-long-image'));
 assert.ok(graph.nodes.filter(node=>node.kind==='script').every(node=>!definitions.get(node.data.scriptKey).legacy));
 assert.equal(buildTemplateGraph('live_universal',{includeLongImage:false},source).nodes.length,21);
 assert.equal(templates.find(item=>item.key==='live_universal').optionalLongImageNodeCount,3);
});
test('HTML layout schemas declare its model task, long output budget and actual webpage output',()=>{
 const fields=parameterSchema('html_layout');
 assert.equal(fields.find(field=>field.key==='modelTask').default,'htmlArticle');
 assert.equal(fields.find(field=>field.key==='maxTokens').default,312000);
 assert.equal(fields.find(field=>field.key==='useReference').default,'yes');
 assert.ok(!fields.some(field=>field.key==='outputFormat'));
 assert.deepEqual(normalizeParameters('html_layout',{modelTask:'htmlArticle',useReference:'no',maxTokens:20000}),{modelTask:'htmlArticle',useReference:'no',maxTokens:20000});
 assert.equal(definitions.get('html_layout').outputs[0].type,'webpage');
 assert.equal(definitions.get('html_layout').outputs[0].format,'html');
});
