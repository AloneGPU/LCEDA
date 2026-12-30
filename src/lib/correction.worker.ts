import {reviewCorrection} from './correctionReview';
self.onmessage=({data})=>{
  try{self.postMessage({result:reviewCorrection(data.project,data.mode)})}
  catch(e){self.postMessage({error:e instanceof Error?e.message:'草稿计算失败'})}
};
