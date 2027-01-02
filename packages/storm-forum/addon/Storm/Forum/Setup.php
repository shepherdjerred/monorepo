<?php

declare(strict_types=1);

namespace Storm\Forum;

use Storm\Forum\Service\ErrorBoundary;
use XF\AddOn\AbstractSetup;
use XF\AddOn\StepRunnerInstallTrait;
use XF\AddOn\StepRunnerUninstallTrait;
use XF\AddOn\StepRunnerUpgradeTrait;
use XF\Db\Schema\Create;

if (!class_exists(ErrorBoundary::class)) {
    require_once __DIR__ . '/Service/ErrorBoundary.php';
}

final class Setup extends AbstractSetup
{
    use StepRunnerInstallTrait;
    use StepRunnerUpgradeTrait;
    use StepRunnerUninstallTrait;

    public function installStep1(): void
    {
        ErrorBoundary::run(__METHOD__, function (): void {
            $this->schemaManager()->createTable('xf_storm_minecraft_link', function (Create $table) {
                $table->addColumn('user_id', 'int')->unsigned();
                $table->addColumn('player_uuid', 'char', 36);
                $table->addColumn('player_name', 'varchar', 64);
                $table->addColumn('linked_at', 'int')->unsigned();
                $table->addPrimaryKey('user_id');
                $table->addUniqueKey('player_uuid');
            });
        }, __FILE__, __LINE__);
    }

    public function installStep2(): void
    {
        ErrorBoundary::run(__METHOD__, function (): void {
            $this->schemaManager()->createTable('xf_storm_minecraft_code', function (Create $table) {
                $table->addColumn('user_id', 'int')->unsigned();
                $table->addColumn('code_hash', 'char', 64);
                $table->addColumn('expires_at', 'int')->unsigned();
                $table->addPrimaryKey('user_id');
                $table->addUniqueKey('code_hash');
            });
        }, __FILE__, __LINE__);
    }

    /**
     * Adds the sign-in provider, switched off. A row that is already there keeps its state.
     *
     * XenForo's admin panel can switch a provider but cannot add one.
     */
    public function installStep3(): void
    {
        ErrorBoundary::run(__METHOD__, function (): void {
            $this->db()->query(
                "INSERT INTO xf_connected_account_provider (provider_id, provider_class, display_order, options)
                    VALUES ('storm_account', ?, 1, '[]')
                    ON DUPLICATE KEY UPDATE provider_id = provider_id",
                'Storm\Forum:Provider\StormAccount',
            );
        }, __FILE__, __LINE__);
    }

    public function upgrade4011470Step1(): void
    {
        ErrorBoundary::run(__METHOD__, function (): void {
            $this->installStep1();
        }, __FILE__, __LINE__);
    }

    public function upgrade4011470Step2(): void
    {
        ErrorBoundary::run(__METHOD__, function (): void {
            $this->installStep2();
        }, __FILE__, __LINE__);
    }

    public function upgrade4012170Step1(): void
    {
        ErrorBoundary::run(__METHOD__, function (): void {
            $this->installStep3();
        }, __FILE__, __LINE__);
    }

    public function uninstallStep1(): void
    {
        ErrorBoundary::run(__METHOD__, function (): void {
            $this->schemaManager()->dropTable('xf_storm_minecraft_code');
            $this->schemaManager()->dropTable('xf_storm_minecraft_link');
        }, __FILE__, __LINE__);
    }

    public function uninstallStep2(): void
    {
        ErrorBoundary::run(__METHOD__, static function (): void {
            \XF::app()->find('XF:ConnectedAccountProvider', 'storm_account')?->delete();
        }, __FILE__, __LINE__);
    }
}
