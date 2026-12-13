<?php
namespace Storm\Forum\Service;

final class MinecraftLinks extends \XF\Service\AbstractService
{
    public const CODE_MINUTES = 10;

    public function linkedPlayer(int $userId): ?array
    {
        $row = $this->app->db()->fetchRow(
            'SELECT player_uuid, player_name FROM xf_storm_minecraft_link WHERE user_id = ?', $userId
        );
        return $row ? [
            'uuid' => $row['player_uuid'],
            'name' => $row['player_name'],
            'mapQuery' => rawurlencode($row['player_name']),
        ] : null;
    }

    public function issue(int $userId): ?string
    {
        $db = $this->app->db();
        $db->beginTransaction();
        try {
            if (!$db->fetchOne('SELECT user_id FROM xf_user WHERE user_id = ? FOR UPDATE', $userId)
                || $this->linkedPlayer($userId) !== null) {
                $db->commit();
                return null;
            }
            $code = bin2hex(random_bytes(16));
            $db->query(
                'INSERT INTO xf_storm_minecraft_code (user_id, code_hash, expires_at) VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), expires_at = VALUES(expires_at)',
                [$userId, hash('sha256', $code), time() + self::CODE_MINUTES * 60]
            );
            $db->commit();
            return $code;
        } catch (\Throwable $error) {
            $db->rollback();
            throw $error;
        }
    }

    public function forget(int $userId): void
    {
        $db = $this->app->db();
        $db->delete('xf_storm_minecraft_code', 'user_id = ?', $userId);
        $db->delete('xf_storm_minecraft_link', 'user_id = ?', $userId);
    }

    /** Pairs an existing forum account with the verified game identity and consumes its code. */
    public function redeem(string $code, string $uuid, string $name): bool
    {
        $db = $this->app->db();
        $hash = hash('sha256', strtolower($code));
        $userId = $db->fetchOne('SELECT user_id FROM xf_storm_minecraft_code WHERE code_hash = ?', $hash);
        if (!$userId) { return false; }

        $db->beginTransaction();
        try {
            $user = $db->fetchOne('SELECT user_id FROM xf_user WHERE user_id = ? FOR UPDATE', $userId);
            $active = $db->fetchOne(
                'SELECT code_hash FROM xf_storm_minecraft_code
                 WHERE user_id = ? AND code_hash = ? AND expires_at > ? FOR UPDATE',
                [$userId, $hash, time()]
            );
            if (!$user || !$active) {
                $db->commit();
                return false;
            }
            $insert = $db->query(
                'INSERT IGNORE INTO xf_storm_minecraft_link (user_id, player_uuid, player_name, linked_at)
                 VALUES (?, ?, ?, ?)', [$userId, strtolower($uuid), $name, time()]
            );
            $linked = $insert->rowsAffected() === 1;
            if ($linked) {
                $db->query('DELETE FROM xf_storm_minecraft_code WHERE user_id = ?', $userId);
            }
            $db->commit();
            return $linked;
        } catch (\Throwable $error) {
            $db->rollback();
            throw $error;
        }
    }
}
