import json,urllib.request,urllib.parse,subprocess,sys
def q(text):
    r=urllib.request.urlopen(urllib.request.Request("http://localhost:50021/audio_query?speaker=3&text="+urllib.parse.quote(text),method="POST"));return json.load(r)
def gen(name,text):
    d=q(text);d['speedScale']=1.1;d['postPhonemeLength']=0.35
    print(name,d['kana'])
    w=urllib.request.urlopen(urllib.request.Request("http://localhost:50021/synthesis?speaker=3",data=json.dumps(d).encode(),headers={'Content-Type':'application/json'})).read()
    open('t.wav','wb').write(w)
    subprocess.run(['ffmpeg','-loglevel','error','-y','-i','t.wav','-ac','1','-b:a','64k',f'/home/user/hayaoshi/voice/{name}.mp3'],check=True)
L={'intro':'イントロクイズのルールを説明します！',
'r1':'曲が流れたら、曲名が分かった人はボタンを押してください',
'r2':'いちばん早く押した人が解答者です',
'r3':'名前が出たら10秒以内に曲名を答えてください',
'r4':'正解なら1点！',
'r5':'不正解や時間切れのときは、次に押した人が答えます',
'r6':'まだ押していない人は、続けてボタンを押せます',
'r7':'最後に結果発表があります！',
'end':'それでは、がんばってください！'}
for n in range(1,51):
    for p in (2,3,5): L[f'bonus{n}-{p}']=f'最後の{n}問はボーナス！正解で{p}点'
for k,v in L.items(): gen(k,v)
