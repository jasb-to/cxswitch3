import { NextResponse } from "next/server";
import { replayProgressiveMarketIntelligence } from "@/lib/progressive-market-intelligence-log";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;

export async function GET(){
  try{
    const replay=await replayProgressiveMarketIntelligence();
    return NextResponse.json({success:true,...replay,disclaimer:"Directional follow-through only. This is not a simulated trade strategy, does not include fees/slippage, and does not alter V29."});
  }catch(error){
    console.error("[MARKET INTELLIGENCE REPLAY] failed:",error);
    return NextResponse.json({success:false,error:"Historical replay is temporarily unavailable."},{status:503});
  }
}
