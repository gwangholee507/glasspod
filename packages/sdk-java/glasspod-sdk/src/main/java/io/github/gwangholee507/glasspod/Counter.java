package io.github.gwangholee507.glasspod;

/** 누적값을 보내는 app.* 지표입니다. 여러 스레드에서 불러도 됩니다. */
public interface Counter {
  /** 1만큼 올립니다. */
  default void inc() {
    inc(1);
  }

  /** amount만큼 올립니다. 0 이상의 유한한 수만 받습니다. */
  void inc(double amount);
}
