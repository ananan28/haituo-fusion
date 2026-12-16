// One scheduler per renderer. Start work only while its message is still visible.
// The transport timeout therefore does not include waiting behind history rows.
function htHistoryScheduler(limit=12){
 let active=0;const queue=new Set();
 const pump=()=>{while(active<limit&&queue.size){
  const task=queue.values().next().value;queue.delete(task);
  if(!task.visible||task.disposed)continue;
  active++;task.started=true;task.observer?.disconnect();
  Promise.resolve().then(()=>{if(!task.disposed&&task.valid())return task.work()}).catch(task.error)
    .finally(()=>{active--;pump()});
 }};
 return (element,valid,work,error=console.error)=>{
  const task={valid,work,error};const visible=value=>{if(task.disposed||task.started)return;task.visible=value;
   if(value){queue.add(task);pump()}else queue.delete(task)};
  if(element&&typeof IntersectionObserver==='function'){
   task.observer=new IntersectionObserver(entries=>{if(entries.length)visible(entries[entries.length-1].isIntersecting)});
   task.observer.observe(element);
  }else visible(true);
  return ()=>{task.disposed=true;task.observer?.disconnect();queue.delete(task)};
 };
}
const htScheduleHistory=htHistoryScheduler();
