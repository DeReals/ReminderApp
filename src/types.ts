export type Priority = 'low' | 'medium' | 'high'

export type TaskSubtask = {
  id: string
  user_id: string
  task_id: string
  title: string
  day_order: number | null
  due_at: string | null
  completed_at: string | null
  created_at: string
}

export type TaskSubtaskDraft = {
  id: string
  title: string
  due_at: string
  completed_at: string | null
}

export type Task = {
  id: string
  user_id: string
  title: string
  description: string
  due_at: string | null
  day_order: number | null
  priority: Priority
  category: string
  completed_at: string | null
  created_at: string
  subtasks: TaskSubtask[]
}

export type TaskDraft = {
  title: string
  description: string
  due_at: string
  priority: Priority
  category: string
  subtasks: TaskSubtaskDraft[]
}

export type StudyReminder = {
  id: string
  user_id: string
  subject: string
  topic: string
  schedule_type: 'once' | 'weekly' | 'spaced'
  remind_at: string | null
  remind_time: string | null
  remind_end_time: string | null
  all_day: boolean
  days_of_week: number[]
  completed_on: string | null
  review_count: number
  enabled: boolean
  created_at: string
}

export type StudyReminderDraft = {
  subject: string
  topic: string
  schedule_type: 'once' | 'weekly' | 'spaced'
  date: string
  time: string
  end_time: string
  all_day: boolean
  days_of_week: number[]
}

export type DisciplineHabit = {
  id: string
  user_id: string
  title: string
  minimum_action: string
  target_action: string | null
  days_of_week: number[]
  cue_time: string | null
  active: boolean
  created_at: string
  archived_at: string | null
  anchor_cue: string | null
  identity_line: string | null
  time_of_day: 'morning' | 'afternoon' | 'evening' | null
  estimated_minutes: number | null
  linked_course: string | null
  color: string | null
  icon: string | null
  sort_order: number
  frequency_type: 'weekdays' | 'weekly'
  weekly_target: number | null
  day_ends_at: string
}

export type DisciplineLog = {
  id: string
  user_id: string
  habit_id: string
  completed_on: string
  local_date: string
  tier: 'minimum' | 'full' | 'exceeded' | null
  note: string | null
  missed_reason: string | null
  completed_at: string | null
}

export type DisciplineHabitDraft = {
  title: string
  minimum_action: string
  target_action: string
  days_of_week: number[]
  frequency_type: 'weekdays' | 'weekly'
  weekly_target: number
  cue_time: string
  anchor_cue: string
  identity_line: string
  time_of_day: '' | 'morning' | 'afternoon' | 'evening'
  estimated_minutes: number | null
  linked_course: string
  color: string
  icon: string
}
