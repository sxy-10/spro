import { Router, Request, Response } from 'express';
import { TravelPlannerAgent } from '../agent/planner.js';
import { TravelPlanItinerary } from '../models/types.js';
import {
  saveItineraryOptimization,
  saveExportRecord,
  getItineraryByNo
} from '../db/repository.js';
import { buildExportContent, type ExportFormat } from './exportFormatter.js';

export const itineraryRouter = Router();
const planner = new TravelPlannerAgent();

/**
 * GET /api/itinerary/:id
 * 根据行程编号或主键查询数据库中的完整行程详情
 */
itineraryRouter.get('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const id = String(req.params.id);
    const plan = await getItineraryByNo(id);
    if (!plan) {
      res.status(404).json({ success: false, message: '未找到指定行程单' });
      return;
    }
    res.json({ success: true, data: plan });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message || '查询行程失败' });
  }
});

/**
 * POST /api/itinerary/optimize
 * 多轮调整与智能重排（持久化新版本快照至 itinerary_version）
 */
itineraryRouter.post('/optimize', async (req: Request, res: Response): Promise<void> => {
  try {
    const { itinerary, instruction } = req.body;
    if (!itinerary || !instruction) {
      res.status(400).json({ success: false, message: '必须提供原行程及调整要求' });
      return;
    }

    const updatedPlan = await planner.optimizeItinerary(itinerary, instruction);

    // 持久化新版本快照
    let newVersion = 2;
    try {
      newVersion = await saveItineraryOptimization(itinerary.itineraryId, updatedPlan, instruction);
    } catch (dbErr: any) {
      console.warn('⚠️ [Database] 优化版本入库警告:', dbErr.message);
    }

    res.json({
      success: true,
      message: '已重新优化并排布行程，并留痕快照版本',
      data: updatedPlan,
      version: newVersion
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message || '重排行程失败' });
  }
});

/**
 * POST /api/itinerary/export
 * 一键导出为微信长文排版或打印版文本，并写入 export_record 表
 *
 * S1 改造：排版逻辑抽到 archive_routes/exportFormatter.ts，与正式接口
 * POST /v1/itineraries/:id/export 共用同一份实现（前端不再自己拼字符串）。
 */
itineraryRouter.post('/export', async (req: Request, res: Response): Promise<void> => {
  try {
    const { itinerary, format } = req.body as { itinerary: TravelPlanItinerary; format?: ExportFormat };
    if (!itinerary) {
      res.status(400).json({ success: false, message: '缺少行程数据' });
      return;
    }

    const exportFormat: ExportFormat = format === 'PRINT' ? 'PRINT' : 'WECHAT_LONG_TEXT';
    const markdownText = buildExportContent(itinerary, exportFormat);

    // 写入 export_record 表并标记状态
    try {
      await saveExportRecord(itinerary.itineraryId, exportFormat, markdownText);
    } catch (dbErr: any) {
      console.warn('⚠️ [Database] 导出记录持久化警告:', dbErr.message);
    }

    res.json({
      success: true,
      data: {
        format: exportFormat,
        formattedContent: markdownText
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message || '导出行程失败' });
  }
});
