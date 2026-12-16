// Tencent accepts a single inline table. More specific node settings win.
function financeHotwords(library='',node=''){
  const words=new Map();
  for(const token of [library,node].join('\n').split(/[,，、;；\r\n]+/)){
    if(!token.trim())continue;
    const [term,weight='5',...extra]=token.trim().split('|').map(x=>x.trim());
    if(!term||extra.length||!/^(?:[1-9]|10|11|100)$/.test(weight))
      throw Object.assign(Error('热词请填写词语或「词语|权重」，权重为 1–11 或 100'),{status:400});
    words.set(term.toLowerCase(),term+'|'+weight);
  }
  if(words.size>128)throw Object.assign(Error('腾讯云财经热词库与节点热词合并后最多支持 128 个不同词语'),{status:400});
  return [...words.values()].join(',');
}
module.exports={financeHotwords};
