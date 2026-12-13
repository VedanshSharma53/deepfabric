-- AlterTable
ALTER TABLE `inventory_movements` ADD COLUMN `return_id` INTEGER NULL,
    MODIFY `type` ENUM('ADJUSTMENT', 'RECEIPT', 'SHIPMENT', 'RETURN') NOT NULL;

-- CreateTable
CREATE TABLE `returns` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `return_code` VARCHAR(60) NOT NULL,
    `order_id` INTEGER NOT NULL,
    `order_line_id` INTEGER NOT NULL,
    `sku_id` INTEGER NOT NULL,
    `location_id` INTEGER NOT NULL,
    `qty` INTEGER UNSIGNED NOT NULL,
    `condition` ENUM('RESTOCK', 'SCRAP') NOT NULL,
    `reason` ENUM('DAMAGED', 'WRONG_ITEM', 'NOT_NEEDED', 'OTHER') NOT NULL,
    `note` VARCHAR(500) NOT NULL,
    `user_id` INTEGER NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `returns_return_code_key`(`return_code`),
    INDEX `returns_order_line_id_idx`(`order_line_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `inventory_movements` ADD CONSTRAINT `inventory_movements_return_id_fkey` FOREIGN KEY (`return_id`) REFERENCES `returns`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `returns` ADD CONSTRAINT `returns_order_id_fkey` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `returns` ADD CONSTRAINT `returns_order_line_id_fkey` FOREIGN KEY (`order_line_id`) REFERENCES `order_lines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `returns` ADD CONSTRAINT `returns_sku_id_fkey` FOREIGN KEY (`sku_id`) REFERENCES `skus`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `returns` ADD CONSTRAINT `returns_location_id_fkey` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `returns` ADD CONSTRAINT `returns_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
