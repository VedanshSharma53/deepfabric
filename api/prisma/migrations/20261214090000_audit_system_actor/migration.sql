-- Automatic replans (the daily replan when the date changes) have no user: their audit rows store NULL.
-- AlterTable
ALTER TABLE `audit_log` MODIFY `user_id` INTEGER NULL;

