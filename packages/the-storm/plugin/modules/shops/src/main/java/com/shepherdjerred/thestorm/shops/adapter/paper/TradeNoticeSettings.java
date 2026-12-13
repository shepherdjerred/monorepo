package com.shepherdjerred.thestorm.shops.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.shops.app.TradeNotices;
import com.shepherdjerred.thestorm.shops.domain.ShopsCopy;

/** Binds {@code shops.trade_notices} to the same {@link TradeNotices} as {@code /shop toggle}. */
final class TradeNoticeSettings {

  private TradeNoticeSettings() {}

  static void bind(SettingsRegistry registry, TradeNotices notices) {
    registry.bindOffline(
        "shops.trade_notices",
        SettingBinding.of(
            owner ->
                notices.loaded()
                    ? SettingBinding.available(SettingValue.of(notices.notices(owner)))
                    : SettingBinding.unavailable(ShopsCopy.settingsTradeNoticesLoading()),
            (owner, value) ->
                notices.loaded()
                    ? notices
                        .set(owner, SettingBinding.on(value))
                        .thenApply(on -> Result.ok(SettingValue.of(on)))
                    : SettingBinding.refused(ShopsCopy.settingsTradeNoticesLoading())));
  }
}
