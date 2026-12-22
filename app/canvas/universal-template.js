const modelDefaults = require('../../shared/model-defaults.json');
const {promptPreview}=require('./parameters');

function buildUniversalLiveGraph(options={},sourceAsset){
  const nodes=[],edges=[];
  function add(id,scriptKey,x,y,label,parameters={}){
    nodes.push({id:'live-'+id,kind:'script',position:{x:40+x*375,y:y*340},data:{scriptKey,label,parameters}});
  }
  function link(from,to,targetHandle='input'){
    edges.push({id:'live-'+from+'-'+to+'-'+targetHandle,source:'live-'+from,target:'live-'+to,sourceHandle:'output',targetHandle});
  }
  function prompt(id,x,y,label,text){
    add('prompt-'+id,'text_input',x,y,label+' · 提示词',{text,outputFormat:'md'});
    link('prompt-'+id,id,'prompt');
  }
  if(sourceAsset){
    nodes.push({id:'live-source',kind:'media',position:{x:40,y:680},data:{assetId:sourceAsset.id,label:sourceAsset.name}});
    link('source','transcode');
  }
  add('transcode','transcode',1,2,'转码为音频',{outputFormat:'mp3'});
  add('asr','asr',2,2,'语音识别',{provider:'tencent',engineModelType:'16k_zh_en_2.0',diarization:'yes',speakerCount:0});
  link('transcode','asr');

  // Only the article branch needs fixed-duration chunks.
  add('split','split_srt',3,1,'字幕拆分',{segmentMinutes:20,overlapMinutes:1});
  prompt('summary',3,0,'分段总结',promptPreview('summary_parts').defaultPrompt);
  add('summary','iterate_llm',4,1,'分段总结 · 集合遍历',{modelTask:'summary',mode:'independent',concurrency:modelDefaults.parallel,outputFormat:'md'});
  add('summary-merge','group_documents',5,1,'按序汇总总结',{groupSize:0,outputFormat:'md',deduplicate:'no',title:'完整总结',sectionHeadings:'numbered',separator:'rule'});
  add('summary-item','collection_item',6,1,'取出完整总结',{index:1,outputFormat:'md'});
  link('asr','split');link('split','summary');link('summary','summary-merge');link('summary-merge','summary-item');
  for(const [id,y,label] of [['article',0,'公众号文章 1'],['article2',2,'公众号文章 2']]){
    prompt(id,7,y,label,promptPreview(id).defaultPrompt);
    add(id,'llm',8,y,label+' · LLM',{modelTask:id,outputFormat:'md'});
    link('summary-item',id);
  }
  add('section-images','section_images',9,3.6,'分段信息图');
  link('article2','section-images');
  if(options.includeLongImage){
    add('prompt-html','text_input',9,1,'HTML 长图 · 提示词',{text:promptPreview('html_article').defaultPrompt,outputFormat:'md'});
    add('html-article','html_layout',9,2,'HTML 长图排版',{modelTask:'htmlArticle',useReference:'yes',maxTokens:modelDefaults.output});
    add('long-image','long_image',10,2,'网页转长图');
    link('prompt-html','html-article','prompt');link('article2','html-article');link('html-article','long-image');
  }

  // Keep the entire timestamped source for the independent selection branch.
  add('units','cut_units',3,4,'观点提取与完整度评级',{modelTask:'cutUnits',singleSpeaker:'auto'});
  prompt('scan',3,3,'智能海选','选出适合独立传播的财经观点，兼顾当日复盘、情绪共鸣、产业逻辑与常青教学。优先选择单人连续表达，有明确开头、论据和结论。允许简短附和，排除被接走的话题和多人闲聊。保留关键条件与风险提示。');
  add('scan','cut_scan',4,4,'智能海选',{modelTask:'cutScan',singleSpeaker:'auto'});
  add('rank','cut_rank',5,4,'全局评审',{modelTask:'cutRank',count:10,length:'mixed'});
  add('bounds','cut_bounds',6,4,'观点边界复核',{modelTask:'cutEdit'});
  add('board','cut_board',7,4,'选片工作台');
  link('asr','units');link('units','scan');link('scan','rank');link('rank','bounds');link('bounds','board');
  return {nodes,edges};
}
module.exports={buildUniversalLiveGraph};
