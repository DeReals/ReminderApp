drop policy if exists "Users can delete their own study subjects" on public.study_subjects;
create policy "Users can delete their own study subjects"
  on public.study_subjects for delete
  using ((select auth.uid()) = user_id);

grant delete on public.study_subjects to authenticated;
