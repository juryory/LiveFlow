// ES3, host returns URI-encoded fields. No JSON polyfill or arbitrary script evaluation.
var LiveFlowPanel = (function () {
    function pack(values) {
        var result = [];
        for (var i=0;i<values.length;i++) result.push(encodeURIComponent(String(values[i])));
        return result.join('|');
    }
    function check(ok,message) { if (!ok) throw Error(message); }
    function active(id) {
        var seq=app.project.activeSequence;
        check(seq && String(seq.sequenceID)===id,'当前序列已切换，请刷新后重试。');
        return seq;
    }
    function state() {
        var p=app.project, s=p.activeSequence, i,j,t,c;
        var fields=[p.name||'',s?s.sequenceID:'',s?s.name:'',p.sequences.numSequences];
        for (i=0;i<p.sequences.numSequences;i++) fields.push(p.sequences[i].sequenceID,p.sequences[i].name);
        if (s) for(i=0;i<s.audioTracks.numTracks;i++){
            t=s.audioTracks[i];
            var preview='',offline=0;
            for(j=0;j<t.clips.numItems;j++){
                c=t.clips[j];
                if(!j)preview=c.name;
                if(c.projectItem && c.projectItem.isOffline && c.projectItem.isOffline())offline++;
            }
            fields.push(t.name,t.clips.numItems,preview,offline,t.isMuted && t.isMuted()?1:0,t.isLocked && t.isLocked()?1:0);
        }
        return fields;
    }
    function selectAudio(s,indices) {
        var i,j,k,t,c,total=0,selected=[],groups=[s.videoTracks,s.audioTracks];
        for(i=0;i<s.audioTracks.numTracks;i++){
            if((','+indices+',').indexOf(','+i+',')<0)continue;
            t=s.audioTracks[i];
            check(!t.isLocked || !t.isLocked(),'请先解锁对白音轨。');
            check(!t.isMuted || !t.isMuted(),'请先取消对白轨道静音。');
            for(j=0;j<t.clips.numItems;j++){
                c=t.clips[j];
                check(!c.projectItem || !c.projectItem.isOffline || !c.projectItem.isOffline(),'请先重新链接离线媒体。');
                if(!c.disabled)selected.push(c);
            }
        }
        check(selected.length,'所选轨道没有可用的音频片段。');
        for(k=0;k<2;k++)for(i=0;i<groups[k].numTracks;i++){
            t=groups[k][i];
            for(j=0;j<t.clips.numItems;j++)if(t.clips[j].isSelected())t.clips[j].setSelected(0,0);
        }
        for(i=0;i<selected.length;i++)selected[i].setSelected(1,i===selected.length-1?1:0);
        for(k=0;k<2;k++)for(i=0;i<groups[k].numTracks;i++){
            t=groups[k][i];
            for(j=0;j<t.clips.numItems;j++)if(t.clips[j].isSelected()){
                check(k===1 && (','+indices+',').indexOf(','+i+',')>=0 && !t.clips[j].disabled,'有其他片段被联动选中，请关闭时间线的链接选择后重试。');
                total++;
            }
        }
        check(total===selected.length,'未能选中全部对白，请检查轨道锁定和链接选择。');
        return [total];
    }
    function media(root,path) {
        for(var i=0;i<root.children.numItems;i++){
            var item=root.children[i],found;
            if(item.type===ProjectItemType.BIN){
                found=media(item,path);
                if(found)return found;
            } else if(item.getMediaPath && String(item.getMediaPath()).replace(/\\/g,'/').toLowerCase()===path)return item;
        }
        return null;
    }
    function run(action,a,b) {
        try {
            a=decodeURIComponent(a||''); b=decodeURIComponent(b||'');
            var result=[],p=app.project,f,s,item,path;
            if(action==='latest'){
                result=[Folder.userData.fsName+'/LiveFlow/premiere/latest.json'];
            } else if(action==='project'){
                f=File.openDialog('选择解压后的 LiveFlow 项目','LiveFlow:*.liveflow');
                result=[f?f.fsName:''];
            } else if(action==='folder'){
                f=Folder.selectDialog('选择含 All.xml 和编号 XML 的 LiveFlow 导出目录');
                result=[f?f.fsName:''];
            } else {
                check(p && p.rootItem,'请先在 Premiere 中打开项目。');
                if(action==='state')result=state();
                else if(action==='select')result=selectAudio(active(a),b);
                else if(action==='open'){
                    p.openSequence(a);
                    active(a);
                } else if(action==='import'){
                    f=new File(a);
                    check(f.exists && /\.xml$/i.test(f.name),'找不到 XML 文件。');
                    check(p.importFiles([f.fsName],false,p.rootItem,false),'PR 未接受 XML，请从项目面板手动导入。');
                } else if(action==='caption'){
                    s=active(a);f=new File(b);
                    check(f.exists && /\.srt$/i.test(f.name),'找不到对应字幕。');
                    path=f.fsName.replace(/\\/g,'/').toLowerCase();
                    item=media(p.rootItem,path);
                    if(!item){
                        check(p.importFiles([f.fsName],true,p.rootItem,false),'SRT 导入失败。');
                        item=media(p.rootItem,path);
                    }
                    check(item,'请等待字幕素材就绪后重试。');
                    check(active(a).createCaptionTrack(item,0),'字幕轨创建失败，请检查已有字幕轨。');
                } else throw Error('未知操作。');
            }
            return pack(['ok'].concat(result));
        } catch(e){return pack(['error',e.message||String(e)]);}
    }
    return {run:run};
}());
