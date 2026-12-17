(async () => {
  console.log('counter-widget')
  function onMount() {
    const { count } = this.getProps();
    console.log(this);

    if (typeof count !== 'number') {
      this.setProps({ count: 0 });
    }
  }

  function increment() {
    console.log('increment');
    const { count = 0 } = this.getProps();
    const nextCount = Number(count) + 1;

    this.setProps({ count: nextCount });
    this.emit('change', { count: nextCount });
  }

  function decrement() {
    console.log('decrement');
    const { count = 0 } = this.getProps();
    const nextCount = Number(count) - 1;

    this.setProps({ count: nextCount });
    this.emit('change', { count: nextCount });
  }
})();
