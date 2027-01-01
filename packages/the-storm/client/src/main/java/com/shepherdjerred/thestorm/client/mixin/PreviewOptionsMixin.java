package com.shepherdjerred.thestorm.client.mixin;

import net.minecraft.client.OptionInstance;
import net.minecraft.client.Options;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** Sets the controlled macOS client's VSync option before its first window swap. */
@Mixin(Options.class)
public abstract class PreviewOptionsMixin {
  @Shadow
  public abstract OptionInstance<Boolean> enableVsync();

  @Inject(method = "<init>", at = @At("TAIL"))
  protected final void stormConfigurePreviewSwap(CallbackInfo unusedCallback) {
    if (System.getProperty("storm.client.session") != null
        && System.getProperty("os.name").startsWith("Mac")) {
      enableVsync().set(false);
    }
  }
}
