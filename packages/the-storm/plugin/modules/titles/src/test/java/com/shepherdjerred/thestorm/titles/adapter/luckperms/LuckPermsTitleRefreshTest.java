package com.shepherdjerred.thestorm.titles.adapter.luckperms;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import java.lang.reflect.Proxy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import net.luckperms.api.event.EventBus;
import net.luckperms.api.event.EventSubscription;
import net.luckperms.api.event.user.UserDataRecalculateEvent;
import net.luckperms.api.model.user.User;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

final class LuckPermsTitleRefreshTest {

  @Test
  void aRecalculationRechecksThatPlayerOnTheMainThreadUntilClosed() throws Exception {
    var handler = new AtomicReference<Consumer<?>>();
    var closed = new AtomicBoolean();
    var events = bus(handler, closed);
    var mainThread = new ArrayList<Runnable>();
    var rechecked = new ArrayList<UUID>();

    var refresh =
        new LuckPermsTitleRefresh(events, "TheStorm", scheduler(mainThread), rechecked::add);

    var player = UUID.randomUUID();
    Consumer.class.getMethod("accept", Object.class).invoke(handler.get(), recalculated(player));
    assertThat(rechecked).isEmpty();
    mainThread.forEach(Runnable::run);
    assertThat(rechecked).containsExactly(player);

    refresh.close();
    assertThat(closed).isTrue();
  }

  private static EventBus bus(AtomicReference<Consumer<?>> handler, AtomicBoolean closed) {
    Object subscription =
        proxy(
            EventSubscription.class,
            (method, args) -> {
              if (method.equals("close")) {
                closed.set(true);
                return null;
              }
              throw new UnsupportedOperationException(method);
            });
    return proxy(
        EventBus.class,
        (method, args) -> {
          if (method.equals("subscribe")
              && args.length == 3
              && args[1].equals(UserDataRecalculateEvent.class)
              && args[2] instanceof Consumer<?> consumer) {
            handler.set(consumer);
            return subscription;
          }
          throw new UnsupportedOperationException(method);
        });
  }

  private static UserDataRecalculateEvent recalculated(UUID player) {
    var user =
        proxy(
            User.class,
            (method, args) -> {
              if (method.equals("getUniqueId")) {
                return player;
              }
              throw new UnsupportedOperationException(method);
            });
    return proxy(
        UserDataRecalculateEvent.class,
        (method, args) -> {
          if (method.equals("getUser")) {
            return user;
          }
          throw new UnsupportedOperationException(method);
        });
  }

  private static Scheduler scheduler(List<Runnable> mainThread) {
    return new Scheduler() {
      @Override
      public void runOnMainThread(Runnable task) {
        mainThread.add(task);
      }

      @Override
      public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
        throw new UnsupportedOperationException();
      }

      @Override
      public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
        throw new UnsupportedOperationException();
      }

      @Override
      public Executor mainThread() {
        return mainThread::add;
      }
    };
  }

  private interface Answer {
    @Nullable Object answer(String method, Object[] args);
  }

  private static <T> T proxy(Class<T> type, Answer answer) {
    return type.cast(
        Proxy.newProxyInstance(
            type.getClassLoader(),
            new Class<?>[] {type},
            (self, method, args) ->
                answer.answer(method.getName(), args == null ? new Object[0] : args)));
  }
}
