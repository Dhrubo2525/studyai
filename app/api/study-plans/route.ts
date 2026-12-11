import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ownedCourse } from "@/lib/courses";
import { inTransaction, row, rows, run } from "@/lib/db";
import { buildPlan } from "@/lib/planner";
import { errorResponse, isResponse, requireUser } from "@/lib/http";

const schema = z.object({
  courseId: z.string().uuid().optional(),
  examDate: z.string().date().optional(),
  dailyStudyHours: z.number().min(0.5).max(16).optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
  breakDays: z.array(z.string().date()).default([]),
  preview: z.boolean().optional(),
  previewId: z.string().uuid().optional(),
});

export async function GET() {
  const auth = await requireUser();
  if (isResponse(auth)) return auth;
  const plans = await rows<any>(
    "SELECT p.*,c.course_name FROM study_plans p JOIN courses c ON c.id=p.course_id WHERE p.user_id=? ORDER BY p.updated_at DESC",
    auth.id,
  );
  const tasks = await rows<any>(
    "SELECT t.*,p.course_id,c.course_name,top.topic_name FROM study_tasks t JOIN study_plans p ON p.id=t.study_plan_id JOIN courses c ON c.id=p.course_id LEFT JOIN topics top ON top.id=t.topic_id WHERE p.user_id=? ORDER BY t.scheduled_date,t.created_at",
    auth.id,
  );
  return NextResponse.json({ plans, tasks });
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (isResponse(auth)) return auth;
  let body: any;
  try { body = await request.json(); } catch { return errorResponse("Request body must be valid JSON."); }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Check the study plan settings.");
  const p = parsed.data;
  if (p.previewId) return approvePreview(p.previewId, auth.id);
  if (!p.courseId || !p.examDate || !p.dailyStudyHours || !p.weekdays) {
    return errorResponse("Provide a course, exam date, available study hours, and study days.");
  }
  const course = await ownedCourse(p.courseId, auth.id);
  if (!course) return errorResponse("Course not found.", 404);
  const topics = await rows<any>(
    "SELECT id,topic_name,estimated_minutes,difficulty_level FROM topics WHERE course_id=? ORDER BY sort_order,created_at",
    p.courseId,
  );
  if (!topics.length) return errorResponse("Add and confirm at least one syllabus topic before generating a plan.", 422);
  const daily = Math.round(p.dailyStudyHours * 60);
  const weekdays = [...new Set(p.weekdays)];
  const existing = await row<{ id: string }>(
    "SELECT id FROM study_plans WHERE user_id=? AND course_id=? ORDER BY created_at DESC LIMIT 1",
    auth.id,
    p.courseId,
  );
  const completed = existing
    ? await rows<any>("SELECT * FROM study_tasks WHERE study_plan_id=? AND completion_status='completed'", existing.id)
    : [];
  if (completed.some((task) => task.scheduled_date > p.examDate!)) {
    return errorResponse("The new examination date is before a completed study task. Choose a date that preserves completed work.", 422);
  }
  const done = completed.map((x: any) => x.topic_id).filter(Boolean) as string[];
  const candidates = topics.filter((t) => !done.includes(t.id));
  const generationMode = candidates.length
    ? "Saved topic estimates · deterministic schedule validation"
    : "No incomplete topics remain";
  const reserved: Record<string, number> = {};
  for (const task of completed) {
    reserved[task.scheduled_date] = (reserved[task.scheduled_date] || 0) + Number(task.estimated_minutes || 0);
  }
  const proposed = buildPlan(
    candidates.map((t) => ({
      ...t,
      difficulty_level: t.difficulty_level,
      estimated_minutes: t.estimated_minutes,
    })),
    p.examDate,
    daily,
    weekdays,
    new Date(),
    p.breakDays,
    reserved,
  );
  if (proposed.warning) return errorResponse(proposed.warning, 422);
  const previewId = randomUUID();
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const details = {
    courseId: p.courseId,
    examDate: p.examDate,
    daily,
    weekdays,
    breakDays: p.breakDays,
    tasks: proposed.tasks,
    completed,
    done,
    snapshot: await rows("SELECT id,topic_name FROM topics WHERE course_id=? ORDER BY sort_order,created_at", p.courseId),
    generationMode,
  };
  await run("DELETE FROM plan_previews WHERE expires_at < ?", new Date().toISOString());
  await run(
    "INSERT INTO plan_previews (id,user_id,course_id,details,expires_at) VALUES (?,?,?,?,?)",
    previewId,
    auth.id,
    p.courseId,
    JSON.stringify(details),
    expiresAt,
  );
  return NextResponse.json(
    {
      previewId,
      tasks: proposed.tasks,
      preservedCompleted: completed.length,
      generationMode,
      expiresAt,
      warning: null,
    },
    { status: 201 },
  );
}

async function approvePreview(previewId: string, userId: string) {
  const preview = await row<any>("SELECT * FROM plan_previews WHERE id=? AND user_id=?", previewId, userId);
  if (!preview) return errorResponse("Study plan preview expired. Generate a new one.", 404);
  if (new Date(preview.expires_at).getTime() < Date.now()) {
    await run("DELETE FROM plan_previews WHERE id=?", previewId);
    return errorResponse("Study plan preview expired. Generate a new one.", 410);
  }
  const d = JSON.parse(preview.details);
  const current = await rows("SELECT id,topic_name FROM topics WHERE course_id=? ORDER BY sort_order,created_at", d.courseId);
  if (JSON.stringify(current) !== JSON.stringify(d.snapshot)) {
    return errorResponse("Course topics changed after this preview. Generate a fresh plan before approving.", 409);
  }
  const loads = new Map<string, number>();
  for (const task of [...d.completed, ...d.tasks]) {
    const taskDate = task.scheduled_date ?? task.date;
    const taskMinutes = Number(task.estimated_minutes ?? task.minutes ?? 0);
    if (!taskDate || taskDate > d.examDate) {
      return errorResponse("A task falls after the examination date.", 409);
    }
    loads.set(taskDate, (loads.get(taskDate) || 0) + taskMinutes);
  }
  if ([...loads.values()].some((n) => n > d.daily)) {
    return errorResponse("A study day exceeds your configured time limit. Review the plan settings.", 409);
  }
  let planId = (
    await row<{ id: string }>(
      "SELECT id FROM study_plans WHERE user_id=? AND course_id=? ORDER BY created_at DESC LIMIT 1",
      userId,
      preview.course_id,
    )
  )?.id;
  const created = !planId;
  planId = planId ?? randomUUID();
  try {
    await inTransaction(async () => {
      if (created) {
        await run(
          "INSERT INTO study_plans (id,user_id,course_id,exam_date,daily_available_minutes,available_weekdays) VALUES (?,?,?,?,?,?)",
          planId,
          userId,
          d.courseId,
          d.examDate,
          d.daily,
          JSON.stringify(d.weekdays),
        );
      } else {
        await run(
          "UPDATE study_plans SET exam_date=?,daily_available_minutes=?,available_weekdays=?,plan_status='active',updated_at=? WHERE id=? AND user_id=?",
          d.examDate,
          d.daily,
          JSON.stringify(d.weekdays),
          new Date().toISOString(),
          planId,
          userId,
        );
        await run("DELETE FROM study_tasks WHERE study_plan_id=? AND completion_status!='completed'", planId);
      }
      for (const task of d.tasks) {
        const completeRows = task.topicId
          ? await rows<{ n: number }>(
              "SELECT COUNT(*) n FROM study_tasks WHERE study_plan_id=? AND topic_id=? AND completion_status='completed'",
              planId,
              task.topicId,
            )
          : await rows<{ n: number }>(
              "SELECT COUNT(*) n FROM study_tasks WHERE study_plan_id=? AND topic_id IS NULL AND completion_status='completed'",
              planId,
            );
        if (Number(completeRows[0]?.n ?? 0) > 0) continue;
        await run(
          "INSERT INTO study_tasks (id,study_plan_id,topic_id,task_title,task_type,scheduled_date,estimated_minutes,priority) VALUES (?,?,?,?,?,?,?,?)",
          randomUUID(),
          planId,
          task.topicId,
          task.title,
          task.type,
          task.date,
          task.minutes,
          task.priority,
        );
      }
      await run("DELETE FROM plan_previews WHERE id=?", previewId);
    });
  } catch {
    return errorResponse("Could not save the study plan. Your existing plan is still available.", 500);
  }
  return NextResponse.json(
    {
      planId,
      tasks: await rows("SELECT * FROM study_tasks WHERE study_plan_id=? ORDER BY scheduled_date,created_at", planId),
      preservedCompleted: d.completed.length,
      generationMode: d.generationMode,
    },
    { status: 201 },
  );
}
