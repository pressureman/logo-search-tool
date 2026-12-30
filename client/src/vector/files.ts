import type {AttachmentAdapter} from '@assistant-ui/react'

// Keep large local files out of the serialized assistant-ui history.
const memory=new Map<string,Blob>()
let database:Promise<IDBDatabase>|undefined
function open(){
 return database??=new Promise((resolve,reject)=>{
 const request=indexedDB.open('logoman-bitmaps',1)
 request.onupgradeneeded=()=>request.result.createObjectStore('files')
 request.onsuccess=()=>resolve(request.result)
 request.onerror=()=>reject(request.error)
 })
}
async function access<T>(fn:(store:IDBObjectStore)=>IDBRequest<T>,write=false){
 const db=await open()
 return new Promise<T>((resolve,reject)=>{
 const tx=db.transaction('files',write?'readwrite':'readonly')
 const req=fn(tx.objectStore('files'))
 tx.oncomplete=()=>resolve(req.result)
 tx.onabort=()=>reject(tx.error)
 })
}
export async function saveFile(blob:Blob){
 const key='bitmap-'+crypto.randomUUID()
 try{await access(s=>s.put(blob,key),true)}catch{memory.set(key,blob);window.dispatchEvent(new Event('logoman:quota'))}
 return key
}
export async function readFile(key:string):Promise<Blob>{
 const blob=memory.get(key)??await access(s=>s.get(key))
 if(!blob)throw Error('本机找不到原图，请重新添加图片。')
 return blob
}
export async function clearFiles(history:string){
 const keys=new Set(history.match(/bitmap-[a-f0-9-]{36}/g)||[])
 for(const key of keys){memory.delete(key);await access(s=>s.delete(key),true).catch(()=>{})}
}
export const sharedPreviews=new WeakSet<File>()
export async function thumbnail(file:Blob){
 const img=await createImageBitmap(file)
 try{
 const scale=Math.min(1,256/Math.max(img.width,img.height))
 const canvas=document.createElement('canvas')
 canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale))
 canvas.getContext('2d')!.drawImage(img,0,0,canvas.width,canvas.height)
 return canvas.toDataURL('image/webp',.85)
 }finally{img.close()}
}
export const attachments:AttachmentAdapter={
 accept:'image/png,image/jpeg,image/webp,image/bmp,image/x-ms-bmp',
 async add({file}){
 return {id:'bitmap-draft',type:'image',file,name:file.name,contentType:file.type,status:{type:'requires-action',reason:'composer-send'}}
 },
 async send({file,name,contentType}){
 const id=await saveFile(file)
 const image=file.size<=20*1024*1024?await thumbnail(file).catch(()=>''):''
 return {id,name,contentType,type:'image',status:{type:'complete'},content:image?[{type:'image',image}]:[],...(sharedPreviews.has(file)?{sharePreview:true}:{})}
 },
 async remove(){}
}
