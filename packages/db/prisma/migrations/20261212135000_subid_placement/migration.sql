-- DropIndex
DROP INDEX "tracking_links_workspace_id_project_id_platform_affiliate_l_key";

-- AlterTable
ALTER TABLE "channels" ADD COLUMN     "link_policy_json" JSONB;

-- AlterTable
ALTER TABLE "tracking_links" ADD COLUMN     "placement" TEXT NOT NULL DEFAULT 'profile';

-- CreateIndex
CREATE UNIQUE INDEX "tracking_links_workspace_id_project_id_platform_placement_a_key" ON "tracking_links"("workspace_id", "project_id", "platform", "placement", "affiliate_link_id");

