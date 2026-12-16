drop policy if exists "Users can delete their own study subjects" on public.study_subjects;
create policy "Users can delete their own study subjects"
  on public.study_subjects for delete
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own study topics" on public.study_topics;
create policy "Users can update their own study topics"
  on public.study_topics for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own study sessions" on public.study_sessions;
create policy "Users can delete their own study sessions"
  on public.study_sessions for delete
  using ((select auth.uid()) = user_id);

grant delete on public.study_subjects to authenticated;
grant update on public.study_topics to authenticated;
grant delete on public.study_sessions to authenticated;
