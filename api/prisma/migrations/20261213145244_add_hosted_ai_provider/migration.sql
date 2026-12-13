-- AlterTable
ALTER TABLE `ai_interactions` MODIFY `provider` ENUM('FALLBACK', 'CLAUDE', 'LOCAL', 'HOSTED') NOT NULL;
